import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startDoorbellClient, type DoorbellClientOptions } from '../src/client.ts';
import { event, fakeGo2rtc, notFound, script, sleep, stream, until, type Behavior } from './fake-go2rtc.ts';

// The doorbell API of the fork (internal/homekit/doorbell.go, branch doorbell/homekit-events): the state first,
// then one "press" event per press, the same frames as the motion API.
const state = (value: 'subscribed' | 'unknown') => `event: state\ndata: {"state":"${value}"}\n\n`;
const press = (kind = 'single', value = 0) =>
    `event: press\ndata: {"press":"${kind}","value":${value},"time":"2026-01-01T00:00:00.000Z"}\n\n`;

const FAST = { silenceMs: 10_000, retryInitialMs: 40, retryMaxMs: 320, notFoundRetryMs: 150 };

async function withDoorbell(behaviors: Behavior[], run: (ctx: {
    url: string; hits: { url: string; headers: Record<string, unknown> }[]; presses: () => number; ends: () => number; logs: string[];
}) => Promise<void>, options: Partial<DoorbellClientOptions> = {}) {
    const srv = await fakeGo2rtc(behaviors);
    let presses = 0;
    let ends = 0;
    const logs: string[] = [];
    const client = startDoorbellClient({
        apiUrl: srv.url, stream: 'sonnette_1', username: 'essai', password: 'mdp-essai-7f3a',
        onPress: () => void presses++, onEnd: () => void ends++, log: message => void logs.push(message),
        timings: FAST, ...options,
    });
    try {
        await run({ url: srv.url, hits: srv.hits, presses: () => presses, ends: () => ends, logs });
    } finally {
        client.stop();
        await srv.close();
    }
}

test('doorbell client: GET /api/homekit/doorbell of the stream, credentials in the header only', async () => {
    await withDoorbell([stream(state('subscribed'))], async ({ hits, logs }) => {
        await until(() => logs.some(line => line.includes('suit l\'appui')), 2000, 'subscribed line');
        assert.equal(hits[0].url, '/api/homekit/doorbell?src=sonnette_1');
        assert.equal(hits[0].headers['accept'], 'text/event-stream');
        assert.equal(hits[0].headers['authorization'], `Basic ${Buffer.from('essai:mdp-essai-7f3a').toString('base64')}`);
        assert.ok(logs.some(line => line.includes('ouvert') && line.includes('sonnette')), logs.join(' | '));
    });
});

test('doorbell client: each press event is a press, two equal presses are two', async () => {
    await withDoorbell([stream(state('subscribed'), press(), press(), press('double', 1), press('long', 2))], async ({ presses }) => {
        await until(() => presses() === 4, 2000, 'four presses');
        await sleep(50);
        assert.equal(presses(), 4);
    });
});

test('doorbell client: the state and motion events are not presses', async () => {
    await withDoorbell([stream(state('subscribed'), event(true), state('unknown'), state('subscribed'))], async ({ presses, logs }) => {
        await until(() => logs.filter(line => line.includes('suit l\'appui')).length === 2, 2000, 'subscribed again');
        assert.equal(presses(), 0);
    });
});

test('doorbell client: a press with an unreadable body still rings, and is logged', async () => {
    await withDoorbell([stream(state('subscribed'), 'event: press\ndata: ???\n\n')], async ({ presses, logs }) => {
        await until(() => presses() === 1, 2000, 'the press');
        assert.ok(logs.some(line => line.includes('illisible')), logs.join(' | '));
    });
});

test('doorbell client: the unknown state is logged once, with what it means', async () => {
    await withDoorbell([stream(state('unknown'), state('unknown'))], async ({ logs }) => {
        await until(() => logs.some(line => line.includes('ne suit pas')), 2000, 'unknown line');
        await sleep(50);
        const lines = logs.filter(line => line.includes('ne suit pas'));
        assert.equal(lines.length, 1);
        assert.ok(lines[0].includes('sonnette_1'));
    });
});

test('doorbell client: a cut ends the presses (onEnd), the next connection replays nothing', async () => {
    const first: Behavior = script(async res => {
        res.write(state('subscribed'));
        res.write(press());
        await sleep(30);
        res.end();
    });
    await withDoorbell([first, stream(state('subscribed'))], async ({ presses, ends, hits, logs }) => {
        await until(() => hits.length === 2, 2000, 'second connection');
        await until(() => logs.filter(line => line.includes('suit l\'appui')).length >= 1, 2000, 'subscribed');
        await sleep(50);
        assert.equal(presses(), 1, 'the press of the first connection only');
        assert.ok(ends() >= 1, 'onEnd at the cut');
        assert.ok(logs.some(line => line.includes('perdue') && line.includes('appui non suivi')), logs.join(' | '));
    });
});

test('doorbell client: a 404 names the doorbell, the stream and the reason', async () => {
    await withDoorbell([notFound('no homekit source with #doorbell=1')], async ({ logs }) => {
        await until(() => logs.some(line => line.includes('404')), 2000, '404 line');
        const line = logs.find(l => l.includes('404'))!;
        assert.ok(line.includes('sonnette'), line);
        assert.ok(line.includes('sonnette_1'), line);
        assert.ok(line.includes('#doorbell=1'), line);
        assert.ok(!logs.some(l => l.includes('mdp-essai-7f3a')), 'the password reached the log');
    });
});
