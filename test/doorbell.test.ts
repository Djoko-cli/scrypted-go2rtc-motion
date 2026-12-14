import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DoorbellClient, DoorbellClientOptions } from '../src/client.ts';
import { CameraDoorbell, GAP_MS, PULSE_MS } from '../src/doorbell.ts';
import { sleep, until } from './fake-go2rtc.ts';

// The HomeKit plugin of Scrypted rings once for each event it sees while binaryState is true. A recorder of the
// writes plays it: it counts the rings, and refuses true written over true (a ring the user did not press).

const PULSE = 60;
const GAP = 20;
const CONNECTION = { apiUrl: 'http://192.0.2.1:1984', username: 'essai', password: 'mdp' };

function fakeStart() {
    const starts: { options: DoorbellClientOptions; stopped: boolean }[] = [];
    const start = (options: DoorbellClientOptions): DoorbellClient => {
        const entry = { options, stopped: false };
        starts.push(entry);
        return { stop: () => void (entry.stopped = true) };
    };
    return { starts, start };
}

function doorbell(stream = 'sonnette_1') {
    const fake = fakeStart();
    const writes: { pressed: boolean; at: number }[] = [];
    const logs: string[] = [];
    let rings = 0;
    let trueOverTrue = 0;
    const bell = new CameraDoorbell({
        stream: () => stream,
        connection: () => CONNECTION,
        setPressed: pressed => {
            if (pressed && writes.at(-1)?.pressed === true) trueOverTrue++;
            if (pressed) rings++;
            writes.push({ pressed, at: performance.now() });
        },
        log: message => void logs.push(message),
        start: fake.start,
        pulseMs: PULSE,
        gapMs: GAP,
    });
    const client = () => fake.starts.at(-1)!.options;
    return { bell, fake, writes, logs, client, rings: () => rings, trueOverTrue: () => trueOverTrue };
}

const values = (writes: { pressed: boolean }[]) => writes.map(w => w.pressed);

test('doorbell: the defaults are a pulse of about 1 s and a gap of about 100 ms', () => {
    assert.equal(PULSE_MS, 1000);
    assert.equal(GAP_MS, 100);
});

test('doorbell: restart opens the doorbell stream of the camera, false first', () => {
    const d = doorbell(' sonnette_1 ');
    d.bell.restart();
    assert.equal(d.fake.starts.length, 1);
    assert.equal(d.client().stream, 'sonnette_1');
    assert.equal(d.client().apiUrl, CONNECTION.apiUrl);
    assert.deepEqual(values(d.writes), [false]);
    d.bell.stop();
});

test('doorbell: a press is a pulse, true then false after the pulse', async () => {
    const d = doorbell();
    d.bell.restart();
    d.client().onPress();
    assert.deepEqual(values(d.writes), [false, true], 'true at once');
    await until(() => d.writes.length === 3, 1000, 'end of the pulse');
    assert.deepEqual(values(d.writes), [false, true, false]);
    assert.ok(d.writes[2].at - d.writes[1].at >= PULSE - 5, `pulse of ${d.writes[2].at - d.writes[1].at} ms`);
    assert.equal(d.rings(), 1);
    assert.ok(d.logs.some(line => line.includes('appui')), 'the press is logged');
    d.bell.stop();
});

test('doorbell: a press during the pulse writes false, then true after the gap, never true over true', async () => {
    const d = doorbell();
    d.bell.restart();
    d.client().onPress();
    await sleep(PULSE / 3);
    d.client().onPress();
    assert.deepEqual(values(d.writes), [false, true, false], 'false at once, in the same turn as the press');
    await until(() => d.writes.length === 4, 1000, 'true after the gap');
    assert.ok(d.writes[3].at - d.writes[2].at >= GAP - 5, `gap of ${d.writes[3].at - d.writes[2].at} ms`);
    await until(() => d.writes.length === 5, 1000, 'end of the second pulse');
    assert.deepEqual(values(d.writes), [false, true, false, true, false]);
    assert.equal(d.rings(), 2, 'two presses, two rings');
    assert.equal(d.trueOverTrue(), 0);
    d.bell.stop();
});

test('doorbell: close presses all ring, one ring each, in pulses separated by false', async () => {
    const d = doorbell();
    d.bell.restart();
    for (let i = 0; i < 4; i++) d.client().onPress(); // one in the pulse, then two during the gap
    await sleep(PULSE / 2);
    d.client().onPress(); // during a later pulse or gap
    await until(() => d.rings() === 5 && d.writes.at(-1)!.pressed === false, 3000, 'five rings, then rest');
    await sleep(PULSE + GAP);
    assert.equal(d.rings(), 5, 'no extra ring');
    assert.equal(d.trueOverTrue(), 0);
    for (let i = 1; i < d.writes.length; i++) assert.notEqual(d.writes[i].pressed, d.writes[i - 1].pressed, 'alternate values');
    d.bell.stop();
});

test('doorbell: a cut writes false at once and forgets the waiting presses; the next press rings again', async () => {
    const d = doorbell();
    d.bell.restart();
    d.client().onPress();
    d.client().onPress();
    d.client().onPress(); // waiting during the gap
    d.client().onEnd();
    assert.equal(d.writes.at(-1)!.pressed, false);
    const rings = d.rings();
    await sleep(PULSE + 3 * GAP);
    assert.equal(d.rings(), rings, 'no press replayed after the cut');
    assert.equal(d.writes.at(-1)!.pressed, false);

    d.client().onPress();
    assert.equal(d.writes.at(-1)!.pressed, true, 'a new press after the cut');
    await sleep(2 * (PULSE + GAP));
    assert.equal(d.rings(), rings + 1, 'one ring for the new press, the presses waiting before the cut stay forgotten');
    d.bell.stop();
});

test('doorbell: a cut during the pulse writes false at once', async () => {
    const d = doorbell();
    d.bell.restart();
    d.client().onPress();
    assert.equal(d.writes.at(-1)!.pressed, true);
    d.client().onEnd();
    assert.deepEqual(values(d.writes), [false, true, false], 'false in the same turn as the cut, not at the end of the pulse');
    await sleep(PULSE + GAP);
    assert.deepEqual(values(d.writes), [false, true, false], 'nothing more after the cut');
    d.bell.stop();
});

test('doorbell: a cut at rest writes nothing more', () => {
    const d = doorbell();
    d.bell.restart();
    d.client().onEnd();
    d.client().onEnd();
    assert.deepEqual(values(d.writes), [false]);
    d.bell.stop();
});

test('doorbell: stop and restart close the client, write false and end the pulse', async () => {
    const d = doorbell();
    d.bell.restart();
    d.client().onPress();
    d.bell.restart();
    assert.equal(d.fake.starts[0].stopped, true);
    assert.equal(d.writes.at(-1)!.pressed, false);
    d.client().onPress();
    d.bell.stop();
    assert.equal(d.fake.starts[1].stopped, true);
    const count = d.writes.length;
    assert.equal(d.writes.at(-1)!.pressed, false);
    await sleep(PULSE + GAP);
    assert.equal(d.writes.length, count, 'no write after stop');
});

test('doorbell: without a stream name, no client and a log line', () => {
    const d = doorbell('  ');
    d.bell.restart();
    assert.equal(d.fake.starts.length, 0);
    assert.ok(d.logs.some(line => line.includes('nom du flux')));
    assert.deepEqual(values(d.writes), [false]);
});
