import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, startMotionClient, type MotionClient, type MotionClientOptions } from '../src/client.ts';
import {
    closedPort, drop, event, fakeGo2rtc, hold, notFound, PING, recorder, script, sleep, status, stream, unauthorized, until,
    type Behavior, type FakeGo2rtc, type Recorder,
} from './fake-go2rtc.ts';

// Test names start with the number of the requirement they hold (E1 to E13, see .superpowers/mutations.json):
// the mutation campaign runs each mutant against the tests of its requirement only.

const FAST = { silenceMs: 300, retryInitialMs: 40, retryMaxMs: 320, notFoundRetryMs: 150 };
// For the tests where a false must come from one cause only (null, a cut, an unreadable message):
// with the 300 ms silence, the silence alone would give the same false and hide a broken cause.
const NO_SILENCE = { timings: { ...FAST, silenceMs: 10_000 } };

async function withClient(
    behaviors: Behavior[],
    run: (ctx: { srv: FakeGo2rtc; rec: Recorder; client: MotionClient }) => Promise<void>,
    options: Partial<MotionClientOptions> = {},
    fallback?: Behavior,
) {
    const srv = await fakeGo2rtc(behaviors, fallback);
    const rec = recorder();
    const client = startMotionClient({
        apiUrl: srv.url, stream: 'camera_1', username: '', password: '',
        onMotion: rec.onMotion, log: rec.log, timings: FAST, ...options,
    });
    try {
        await run({ srv, rec, client });
    } finally {
        client.stop();
        await srv.close();
    }
}

// Counts the timers armed by the client itself (found by their call stack) until `stop()` is called.
function countClientTimers() {
    const counts = { set: 0 };
    const realSet = globalThis.setTimeout;
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
        if ((new Error().stack ?? '').includes('/src/client.ts')) counts.set++;
        return realSet(...args);
    }) as typeof setTimeout;
    return { counts, stop: () => { globalThis.setTimeout = realSet; } };
}

test('E1 initial state: the first event of the stream is applied (false)', async () => {
    await withClient([stream(event(false))], async ({ rec }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        await sleep(50);
        assert.deepEqual(rec.motions, [false]);
    }, NO_SILENCE);
});

test('E1 initial state: the first event of the stream is applied (true)', async () => {
    await withClient([stream(event(true))], async ({ rec }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        await sleep(50);
        assert.deepEqual(rec.motions, [true]);
    }, NO_SILENCE);
});

test('E2 changes: every change is applied, in order', async () => {
    const behavior = script(async res => {
        res.write(event(false));
        await sleep(30);
        res.write(event(true));
        await sleep(30);
        res.write(event(false));
        await sleep(30);
        res.write(event(true));
    });
    await withClient([behavior], async ({ rec }) => {
        await until(() => rec.motions.length >= 4, 2000, 'four changes');
        await sleep(50);
        assert.deepEqual(rec.motions, [false, true, false, true]);
    });
});

test('E2 changes: a repeated value is given once', async () => {
    await withClient([stream(event(true), event(true), event(false), event(false))], async ({ rec }) => {
        await until(() => rec.motions.length >= 2, 2000, 'two changes');
        await sleep(50);
        assert.deepEqual(rec.motions, [true, false]);
    });
});

test('E2 changes: 2 800 repetitions are written once, log nothing and arm no timer', async () => {
    // the phase 1 bench saw about 2 800 {"motion":false} in a row, sent by the camera itself (07/12/2026)
    let release!: () => void;
    const gate = new Promise<void>(resolve => release = resolve);
    let sent = false;
    const behavior = script(async res => {
        res.write(event(false));
        await gate;
        for (let i = 0; i < 28; i++) res.write(event(false).repeat(100));
        res.write(event(true)); // the witness: the client has read the whole burst once it gives this true
        sent = true;
    });
    await withClient([behavior], async ({ rec }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        const lines = rec.logs.length;
        // the timers armed or cleared by the client itself during the repetitions, found by their call stack
        const counts = { set: 0, clear: 0 };
        const fromClient = () => (new Error().stack ?? '').includes('/src/client.ts');
        const realSet = globalThis.setTimeout;
        const realClear = globalThis.clearTimeout;
        globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
            if (fromClient()) counts.set++;
            return realSet(...args);
        }) as typeof setTimeout;
        globalThis.clearTimeout = ((...args: Parameters<typeof clearTimeout>) => {
            if (fromClient()) counts.clear++;
            return realClear(...args);
        }) as typeof clearTimeout;
        try {
            release();
            await until(() => sent, 2000, 'repetitions sent');
            await until(() => rec.motions.length >= 2, 2000, 'the true that ends the burst');
        } finally {
            globalThis.setTimeout = realSet;
            globalThis.clearTimeout = realClear;
        }
        assert.deepEqual(rec.motions, [false, true]);
        assert.equal(rec.logs.length, lines, `lines logged during the repetitions: ${rec.logs.length - lines}`);
        assert.deepEqual(counts, { set: 0, clear: 0 }, `timers of the client during the repetitions: ${JSON.stringify(counts)}`);
    }, NO_SILENCE);
});

test('E3 null: an unknown state gives false', async () => {
    const behavior = script(async res => {
        res.write(event(true));
        await sleep(30);
        res.write(event(null));
    });
    await withClient([behavior], async ({ rec }) => {
        await until(() => rec.motions.length >= 2, 2000, 'true then the null');
        await sleep(50);
        assert.deepEqual(rec.motions, [true, false]);
    }, NO_SILENCE);
});

test('E3 null: null as the first state gives false', async () => {
    await withClient([stream(event(null))], async ({ rec }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        assert.deepEqual(rec.motions, [false]);
    }, NO_SILENCE);
});

test('E4 cut: a connection reset during motion gives false at once', async () => {
    const behavior = script(async (res) => {
        res.write(event(true));
        await sleep(50);
        res.socket?.destroy();
    });
    await withClient([behavior], async ({ rec, srv }) => {
        await until(() => rec.motions.length >= 2, 2000, 'true then the cut');
        assert.deepEqual(rec.motions, [true, false]);
        // false comes from the cut, not from the silence timer (300 ms)
        const cutAt = srv.hits[0].closedAt!;
        assert.ok(rec.times[1] - cutAt < 150, `false ${Math.round(rec.times[1] - cutAt)} ms after the cut`);
    });
});

test('E4 cut: a stream that ends during motion gives false', async () => {
    const behavior = script(async res => {
        res.write(event(true));
        await sleep(50);
        res.end();
    });
    await withClient([behavior], async ({ rec }) => {
        await until(() => rec.motions.length >= 2, 2000, 'true then the end');
        assert.deepEqual(rec.motions, [true, false]);
    }, NO_SILENCE);
});

test('E4 cut: each cut of a working stream is logged', async () => {
    const cut = () => script(async res => {
        res.write(event(false));
        await sleep(30);
        res.socket?.destroy();
    });
    await withClient([cut(), cut()], async ({ srv, rec }) => {
        await until(() => srv.hits.length >= 3, 3000, 'two cuts');
        await sleep(30);
        const lines = rec.logs.filter(line => line.includes('perdue'));
        assert.equal(lines.length, 2, `lines of a cut: ${lines.length}`);
    }, NO_SILENCE, stream(event(false)));
});

test('E5 silence: a silence that repeats on requests never answered is logged once', async () => {
    await withClient([], async ({ srv, rec }) => {
        await until(() => srv.hits.length >= 4, 4000, 'three silences');
        const lines = rec.logs.filter(line => line.includes('aucune donnée'));
        assert.equal(lines.length, 1, `lines of a silence: ${lines.length}`);
    }, {}, hold());
});

test('E5 silence: no data at all for silenceMs gives false and a new connection', async () => {
    await withClient([stream(event(true))], async ({ rec, srv }) => {
        await until(() => rec.motions.length >= 2, 3000, 'true then the silence');
        assert.deepEqual(rec.motions, [true, false]);
        const after = rec.times[1] - rec.times[0];
        assert.ok(after >= 250, `false after ${Math.round(after)} ms, before the silence delay (300 ms)`);
        assert.ok(after <= 450, `false after ${Math.round(after)} ms, long after the silence delay (300 ms): the timer is armed again for too long`);
        await until(() => srv.hits.length >= 2, 2000, 'a new connection after the silence');
    });
});

test('E5 silence: the pings keep the connection and the motion', async () => {
    const behavior = script(async res => {
        res.write(event(true));
        for (let i = 0; i < 9; i++) {
            await sleep(100);
            res.write(PING);
        }
    });
    await withClient([behavior], async ({ rec, srv }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        const timers = countClientTimers();
        try {
            await sleep(950);
        } finally {
            timers.stop();
        }
        assert.deepEqual(rec.motions, [true], 'the motion fell while pings were coming');
        assert.equal(srv.hits.length, 1);
        // Measured: 4 (a re-arm at about 300, 500, 700 and 900 ms, each after the silence delay minus the 100 ms
        // since the last ping). One more is the margin; a re-arm in a loop (1 ms) gives hundreds.
        assert.ok(timers.counts.set <= 5, `timers armed by the client in 950 ms: ${timers.counts.set}`);
    });
});

test('E5 silence: a request never answered is abandoned after silenceMs', async () => {
    await withClient([hold()], async ({ srv }) => {
        await until(() => srv.hits.length >= 2, 3000, 'a second request');
        const gap = srv.hits[1].at - srv.hits[0].at;
        assert.ok(gap >= 250, `second request ${Math.round(gap)} ms after the first`);
    }, {}, stream(event(false)));
});

test('E5 silence: the default delay is 45 s, three go2rtc pings', () => {
    assert.equal(DEFAULTS.silenceMs, 45_000);
});

test('E6 reopening: the waits grow after each failure, up to a ceiling', async () => {
    await withClient([], async ({ srv }) => {
        await until(() => srv.hits.length >= 6, 5000, 'six attempts');
        const gaps = srv.hits.slice(1, 6).map((hit, i) => hit.at - srv.hits[i].at);
        const shown = gaps.map(Math.round).join(', ');
        // expected about 40, 80, 160, 320, 320 ms
        assert.ok(gaps[0] >= 30 && gaps[0] < 120, `first wait: ${shown}`);
        assert.ok(gaps[1] >= gaps[0] * 1.5, `second wait does not grow: ${shown}`);
        assert.ok(gaps[2] >= gaps[1] * 1.5, `third wait does not grow: ${shown}`);
        assert.ok(gaps[4] < 320 * 1.6, `no ceiling: ${shown}`);
    }, {}, drop());
});

test('E6 reopening: the wait starts again from the shortest after a working stream', async () => {
    const behaviors = [drop(), drop(), drop(), script(async res => {
        res.write(event(false));
        await sleep(30);
        res.socket?.destroy();
    })];
    await withClient(behaviors, async ({ srv }) => {
        await until(() => srv.hits.length >= 5, 5000, 'five attempts');
        const wait = srv.hits[4].at - srv.hits[3].closedAt!;
        // without the reset the wait would be 320 ms
        assert.ok(wait < 150, `wait after a working stream: ${Math.round(wait)} ms`);
    }, {}, stream(event(false)));
});

test('E6 reopening: the default waits', () => {
    assert.equal(DEFAULTS.retryInitialMs, 1_000);
    assert.equal(DEFAULTS.retryMaxMs, 60_000);
});

test('E7 404: logged once, retried slowly, then the stream is followed', async () => {
    const behaviors = [notFound(), notFound(), notFound(), stream(event(true))];
    await withClient(behaviors, async ({ srv, rec }) => {
        await until(() => rec.motions.includes(true), 3000, 'motion after the 404s');
        const lines = rec.logs.filter(line => line.includes('404'));
        assert.equal(lines.length, 1, `404 lines: ${lines.length}`);
        assert.ok(lines[0].includes('no homekit source with #motion=1'), 'the reason given by go2rtc');
        assert.ok(lines[0].includes('camera_1'), 'the stream name');
        const gaps = srv.hits.slice(1, 4).map((hit, i) => hit.at - srv.hits[i].at);
        for (const gap of gaps) assert.ok(gap >= 120, `404 retried after ${Math.round(gap)} ms`);
        // the slow pace is constant, not the growing wait
        assert.ok(gaps[1] < gaps[0] * 1.5, `the 404 wait grows: ${gaps.map(Math.round).join(', ')}`);
    });
});

test('E7 404: the default retry is slow, a minute', () => {
    assert.equal(DEFAULTS.notFoundRetryMs, 60_000);
    assert.ok(DEFAULTS.notFoundRetryMs > DEFAULTS.retryInitialMs * 10);
});

test('E7 404: a new 404 after a working stream is logged again', async () => {
    const behaviors = [notFound(), script(async res => {
        res.write(event(false));
        await sleep(30);
        res.socket?.destroy();
    }), notFound('stream not found')];
    await withClient(behaviors, async ({ srv, rec }) => {
        await until(() => srv.hits.length >= 3, 3000, 'three attempts');
        await until(() => rec.logs.filter(line => line.includes('404')).length >= 2, 1000, 'second 404 line');
        assert.ok(rec.logs.some(line => line.includes('stream not found')), 'the reason of the second 404');
    }, {}, notFound());
});

// The planted secret and everything that would reveal it: the password, the user:password pair,
// and their base64 forms (the Authorization header).
const USER = 'essai-utilisateur';
const SECRET = 'MDP-ESSAI-91c4e7';
const REVEALING = [
    SECRET,
    `${USER}:${SECRET}`,
    Buffer.from(`${USER}:${SECRET}`).toString('base64'),
    Buffer.from(SECRET).toString('base64'),
];
const reveals = (text: string) => REVEALING.some(form => text.includes(form));

test('E8 401: the witness, the planted secret is sent in the header and the search sees it', async () => {
    await withClient([unauthorized()], async ({ srv }) => {
        await until(() => srv.hits.length >= 1, 2000, 'first request');
        const header = srv.hits[0].headers.authorization ?? '';
        assert.equal(header, `Basic ${Buffer.from(`${USER}:${SECRET}`).toString('base64')}`, 'Authorization header');
        // the search finds the secret in the header and in its decoded form
        assert.ok(reveals(header), 'the search does not see the header');
        assert.ok(reveals(Buffer.from(header.slice(6), 'base64').toString()), 'the search does not see the decoded header');
    }, { username: USER, password: SECRET });
});

test('E8 401: logged, without the secret', async () => {
    await withClient([unauthorized(), unauthorized(), unauthorized()], async ({ srv, rec }) => {
        await until(() => srv.hits.length >= 3, 3000, 'three refused attempts');
        const lines = rec.logs.filter(line => line.includes('401'));
        assert.equal(lines.length, 1, `401 lines: ${lines.length}`);
        assert.ok(!reveals(rec.logs.join('\n')), 'the secret or its base64 form was found in the log');
        assert.deepEqual(rec.motions.filter(m => m), [], 'motion without a stream');
    }, { username: USER, password: SECRET }, unauthorized());
});

test('E8 401: the line names the two fields of the go2rtc API by their titles', async () => {
    await withClient([unauthorized()], async ({ rec }) => {
        await until(() => rec.logs.some(line => line.includes('401')), 2000, 'the 401 line');
        const line = rec.logs.find(l => l.includes('401')) ?? '';
        assert.ok(line.includes('« Identifiant de l\'API go2rtc »'), 'the user name field is not named by its title');
        assert.ok(line.includes('« Mot de passe de l\'API go2rtc »'), 'the password field is not named by its title');
    }, { username: USER, password: SECRET }, unauthorized());
});

test('E9 credentials: only in the Authorization header, never in the URL', async () => {
    await withClient([stream(event(false))], async ({ srv }) => {
        await until(() => srv.hits.length >= 1, 2000, 'first request');
        const { url, headers } = srv.hits[0];
        assert.ok(!reveals(url), 'the secret was found in the URL');
        assert.ok(!url.includes(USER), 'the user name was found in the URL');
        assert.ok(reveals(headers.authorization ?? ''), 'witness: the header carries the credentials');
    }, { username: USER, password: SECRET });
});

test('E9 credentials: a network error is logged without the secret', async () => {
    const port = await closedPort();
    const rec = recorder();
    const client = startMotionClient({
        apiUrl: `http://127.0.0.1:${port}`, stream: 'camera_1', username: USER, password: SECRET,
        onMotion: rec.onMotion, log: rec.log, timings: FAST,
    });
    try {
        await until(() => rec.logs.length > 0, 2000, 'a log line');
        await sleep(400); // several retries
        assert.ok(rec.logs.some(line => line.includes('ECONNREFUSED')), 'the cause of the failure');
        assert.equal(rec.logs.filter(line => line.includes('ECONNREFUSED')).length, 1, 'the same failure is logged once');
        // only the code: the message of the error (with the address) is not logged
        assert.ok(!rec.logs.some(line => line.includes('127.0.0.1')), 'the message of the error was logged');
        assert.ok(!reveals(rec.logs.join('\n')), 'the secret or its base64 form was found in the log');
    } finally {
        client.stop();
    }
});

test('E9 credentials: a reset and a silence are logged without the secret', async () => {
    const behaviors = [script(async res => {
        res.write(event(true));
        await sleep(30);
        res.socket?.destroy();
    }), stream(event(true))];
    await withClient(behaviors, async ({ rec }) => {
        await until(() => rec.motions.length >= 4, 3000, 'reset, then silence');
        assert.ok(rec.logs.length >= 2, `log lines: ${rec.logs.length}`);
        assert.ok(!reveals(rec.logs.join('\n')), 'the secret or its base64 form was found in the log');
    }, { username: USER, password: SECRET });
});

test('E9 credentials: no Authorization header without credentials', async () => {
    await withClient([stream(event(false))], async ({ srv }) => {
        await until(() => srv.hits.length >= 1, 2000, 'first request');
        assert.equal(srv.hits[0].headers.authorization, undefined);
    });
});

test('E12 request: GET /api/homekit/motion?src=<stream>, for an event stream', async () => {
    await withClient([stream(event(false))], async ({ srv }) => {
        await until(() => srv.hits.length >= 1, 2000, 'first request');
        const url = new URL(srv.hits[0].url, 'http://x');
        assert.equal(url.pathname, '/api/homekit/motion');
        assert.equal(url.searchParams.get('src'), 'cam & 1');
        assert.equal(srv.hits[0].headers.accept, 'text/event-stream');
    }, { stream: 'cam & 1' });
});

test('E13 messages: only the motion events count', async () => {
    const other = 'event: other\ndata: {"motion":true}\n\n';
    const unnamed = 'data: {"motion":true}\n\n';
    await withClient([stream(event(false), other, unnamed, PING)], async ({ rec }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        await sleep(100);
        assert.deepEqual(rec.motions, [false]);
    });
});

for (const [name, data] of [['broken JSON', '{"motion":'], ['a value that is not a boolean', '{"motion":"yes"}']]) {
    test(`E13 messages: an unreadable motion message gives false (${name})`, async () => {
        const behavior = script(async res => {
            res.write(event(true));
            await sleep(30);
            res.write(`event: motion\ndata: ${data}\n\n`);
        });
        await withClient([behavior], async ({ rec }) => {
            await until(() => rec.motions.length >= 2, 2000, 'true then false');
            await sleep(50);
            assert.deepEqual(rec.motions, [true, false]);
            assert.ok(rec.logs.some(line => line.includes('illisible')), 'the unreadable message is logged');
        }, NO_SILENCE);
    });
}

test('E13 messages: a 200 answer that is not an event stream is a failure', async () => {
    await withClient([status(200, 'text/html'), stream(event(true))], async ({ srv, rec }) => {
        await until(() => rec.motions.includes(true), 3000, 'motion from the second attempt');
        assert.equal(srv.hits.length, 2);
        assert.ok(rec.logs.some(line => line.includes('text/html')), 'the unexpected type is logged');
    });
});

test('E3 null: the unknown state is logged once, and its end', async () => {
    const behavior = script(async res => {
        res.write(event(null));
        await sleep(20);
        res.write(event(null));
        await sleep(20);
        res.write(event(true));
        await sleep(20);
        res.write(event(null));
    });
    await withClient([behavior], async ({ rec }) => {
        await until(() => rec.motions.length >= 3, 2000, 'false, true, false');
        await sleep(30);
        const unknown = rec.logs.filter(line => line.includes('null'));
        assert.equal(unknown.length, 2, `lines of an unknown state: ${unknown.length}`);
        assert.ok(unknown[0].includes('consommateur'), 'the line says why go2rtc may not know the state');
        assert.equal(rec.logs.filter(line => line.includes('de nouveau connu')).length, 1);
    }, NO_SILENCE);
});

test('secret: a 404 that sends back the Authorization header does not put it in the log', async () => {
    let sent = '';
    const echo: Behavior = (res, hit) => {
        sent = `refused: ${hit.headers.authorization}`;
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`${sent}\n`);
    };
    await withClient([echo], async ({ rec }) => {
        await until(() => rec.logs.some(line => line.includes('404')), 2000, '404 line');
        assert.ok(reveals(sent), 'witness: the body sent back carries the credentials');
        const log = rec.logs.join('\n');
        assert.ok(!reveals(log), 'the secret or its base64 form was found in the log');
        assert.ok(log.includes('…'), 'the secret is replaced by an ellipsis');
    }, { username: USER, password: SECRET });
});

test('secret: an answer whose content type holds the Authorization header does not put it in the log', async () => {
    let sent = '';
    const echo: Behavior = (res, hit) => {
        sent = `text/plain; note=${hit.headers.authorization}`;
        res.writeHead(200, { 'Content-Type': sent });
        res.end('x\n');
    };
    await withClient([echo], async ({ rec }) => {
        await until(() => rec.logs.some(line => line.includes('sans flux')), 2000, 'type line');
        assert.ok(reveals(sent), 'witness: the content type sent back carries the credentials');
        assert.ok(!reveals(rec.logs.join('\n')), 'the secret or its base64 form was found in the log');
    }, { username: USER, password: SECRET }, hold());
});

test('E7 404: each reason given by go2rtc is logged once', async () => {
    await withClient([notFound('stream not found'), notFound('stream not found'), notFound()], async ({ srv, rec }) => {
        await until(() => srv.hits.length >= 3, 3000, 'three 404');
        await sleep(30);
        assert.equal(rec.logs.filter(line => line.includes('stream not found')).length, 1);
        assert.equal(rec.logs.filter(line => line.includes('no homekit source')).length, 1);
    }, {}, notFound());
});

test('E13 messages: a text from the server cannot forge a console line', async () => {
    // line and paragraph separators, bidi controls: shown as one space
    await withClient([notFound('a\u2028b\u2029c\u202ed\u2066e\u0007f')], async ({ rec }) => {
        await until(() => rec.logs.some(line => line.includes('404')), 2000, '404 line');
        const line = rec.logs.find(l => l.includes('404'))!;
        assert.ok(line.includes('a b c d e f'), JSON.stringify(line));
    });
});

test('E13 messages: more than 64 KB without the end of an event is a failure', async () => {
    const behavior = script(async res => {
        res.write(event(true));
        res.write('data: ' + 'x'.repeat(70_000));
    });
    await withClient([behavior], async ({ srv, rec }) => {
        await until(() => srv.hits.length >= 2, 2000, 'a new connection');
        assert.deepEqual(rec.motions.slice(0, 2), [true, false]);
        assert.ok(rec.logs.some(line => line.includes('64 Ko')), rec.logs.join(' | '));
    }, NO_SILENCE, stream(event(false)));
});

test('E4 cut: an answer other than 200, 401 or 404 is retried with the growing wait', async () => {
    await withClient([status(500), status(500), stream(event(true))], async ({ srv, rec }) => {
        await until(() => rec.motions.includes(true), 3000, 'motion after two 500');
        assert.ok(rec.logs.some(line => line.includes('500')), 'the status is logged');
        const gaps = srv.hits.slice(1, 3).map((hit, i) => hit.at - srv.hits[i].at);
        assert.ok(gaps[1] >= gaps[0] * 1.5, `the wait does not grow: ${gaps.map(Math.round).join(', ')}`);
    });
});

test('stop: no motion and no request after stop, and the connection is closed', async () => {
    const behavior = script(async res => {
        res.write(event(false));
        await sleep(150);
        res.write(event(true));
    });
    await withClient([behavior], async ({ srv, rec, client }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        client.stop();
        await sleep(300);
        assert.deepEqual(rec.motions, [false]);
        assert.equal(srv.hits.length, 1);
        assert.ok(srv.hits[0].closedAt !== undefined, 'the client left the connection open');
    }, {}, stream(event(true)));
});

test('stop: stop releases its pending timer', async () => {
    const timers = () => process.getActiveResourcesInfo().filter(kind => kind === 'Timeout').length;
    await withClient([notFound()], async ({ rec, client }) => {
        await until(() => rec.logs.some(line => line.includes('404')), 2000, '404 line');
        const before = timers(); // the retry of the 404, due in 10 s
        client.stop();
        assert.equal(timers(), before - 1, 'the retry timer outlives stop');
    }, { timings: { ...FAST, notFoundRetryMs: 10_000 } });
});

test('stop: stop releases the silence timer of an open stream', async () => {
    const timers = () => process.getActiveResourcesInfo().filter(kind => kind === 'Timeout').length;
    await withClient([stream(event(true))], async ({ rec, client }) => {
        await until(() => rec.motions.length > 0, 2000, 'first motion');
        const before = timers(); // the silence timer, due in 10 s
        client.stop();
        assert.equal(timers(), before - 1, 'the silence timer outlives stop');
    }, NO_SILENCE);
});

test('stop: a stop during a retry wait cancels the retry', async () => {
    await withClient([drop()], async ({ srv, client }) => {
        await until(() => srv.hits.length >= 1, 2000, 'first request');
        await sleep(10);
        client.stop();
        await sleep(200);
        assert.equal(srv.hits.length, 1);
    }, {}, stream(event(true)));
});
