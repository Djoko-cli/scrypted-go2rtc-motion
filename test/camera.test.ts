import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CameraMotion, REASSERT_MS, type Connection } from '../src/camera.ts';
import type { MotionClient, MotionClientOptions } from '../src/client.ts';
import { event, fakeGo2rtc, script, sleep, stream, until } from './fake-go2rtc.ts';

// A fake start of the client: notes each start and each stop.
function fakeStart() {
    const starts: { options: MotionClientOptions; stopped: boolean }[] = [];
    const start = (options: MotionClientOptions): MotionClient => {
        const entry = { options, stopped: false };
        starts.push(entry);
        return { stop: () => void (entry.stopped = true) };
    };
    return { starts, start };
}

function camera(settings: { stream: string; connection: Connection }, start?: (o: MotionClientOptions) => MotionClient,
    guard?: { published: () => boolean | undefined; reassertMs: number; accept?: (detected: boolean) => void }) {
    const motions: boolean[] = [];
    const logs: string[] = [];
    const cam = new CameraMotion({
        stream: () => settings.stream,
        connection: () => settings.connection,
        setMotion: detected => {
            motions.push(detected);
            guard?.accept?.(detected); // Scrypted publishes the write, unless another extension holds MotionSensor
        },
        log: message => void logs.push(message),
        start,
        published: guard?.published,
        reassertMs: guard?.reassertMs,
    });
    return { cam, motions, logs };
}

// The motion the camera publishes: the writes of this extension, unless another extension holds MotionSensor.
function publishedState(initial: boolean) {
    const state = { value: initial as boolean | undefined, accepted: true };
    return { state, published: () => state.value, accept: (detected: boolean) => { if (state.accepted) state.value = detected; } };
}

const CONNECTION = { apiUrl: 'http://192.0.2.1:1984', username: 'essai', password: 'mdp' };

test('camera: restart opens the stream with the current settings, motion false first', () => {
    const fake = fakeStart();
    const { cam, motions } = camera({ stream: ' camera_1 ', connection: CONNECTION }, fake.start);
    cam.restart();
    assert.equal(fake.starts.length, 1);
    const { options } = fake.starts[0];
    assert.equal(options.stream, 'camera_1');
    assert.equal(options.apiUrl, CONNECTION.apiUrl);
    assert.equal(options.username, CONNECTION.username);
    assert.equal(options.password, CONNECTION.password);
    assert.deepEqual(motions, [false]);
});

test('camera: the motion of the client reaches the camera', () => {
    const fake = fakeStart();
    const { cam, motions } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start);
    cam.restart();
    fake.starts[0].options.onMotion(true);
    fake.starts[0].options.onMotion(false);
    assert.deepEqual(motions, [false, true, false]);
});

test('camera: each change of the stream is logged with its value, the false of a restart is not', () => {
    const fake = fakeStart();
    const { cam, logs } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start);
    cam.restart();
    cam.restart();
    assert.deepEqual(logs, []);
    fake.starts[1].options.onMotion(true);
    fake.starts[1].options.onMotion(false);
    assert.equal(logs.length, 2);
    assert.match(logs[0], /mouvement détecté/);
    assert.match(logs[1], /fin du mouvement/);
});

test('camera: a value equal to the last one written is neither written nor logged', () => {
    const fake = fakeStart();
    const { cam, motions, logs } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start);
    cam.restart(); // writes false
    fake.starts[0].options.onMotion(false); // the first state of the stream, false: nothing new
    assert.deepEqual(motions, [false]);
    assert.deepEqual(logs, []);
    fake.starts[0].options.onMotion(true);
    fake.starts[0].options.onMotion(true);
    assert.deepEqual(motions, [false, true]);
    assert.equal(logs.length, 1);
});

test('camera: a new restart stops the previous client and takes the new settings', () => {
    const fake = fakeStart();
    const settings = { stream: 'camera_1', connection: CONNECTION };
    const { cam, motions } = camera(settings, fake.start);
    cam.restart();
    fake.starts[0].options.onMotion(true);
    settings.stream = 'camera_2';
    settings.connection = { ...CONNECTION, password: 'nouveau' };
    cam.restart();
    assert.equal(fake.starts.length, 2);
    assert.equal(fake.starts[0].stopped, true);
    assert.equal(fake.starts[1].stopped, false);
    assert.equal(fake.starts[1].options.stream, 'camera_2');
    assert.equal(fake.starts[1].options.password, 'nouveau');
    assert.deepEqual(motions, [false, true, false]);
});

test('camera: without a stream name, no client, motion false, one line', () => {
    const fake = fakeStart();
    const { cam, motions, logs } = camera({ stream: '  ', connection: CONNECTION }, fake.start);
    cam.restart();
    assert.equal(fake.starts.length, 0);
    assert.deepEqual(motions, [false]);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /flux/);
});

test('camera: stop stops the client and gives false', () => {
    const fake = fakeStart();
    const { cam, motions } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start);
    cam.restart();
    fake.starts[0].options.onMotion(true);
    cam.stop();
    assert.equal(fake.starts[0].stopped, true);
    assert.deepEqual(motions, [false, true, false]);
});

test('camera: guard, a value left by a detection just disabled is rewritten', async () => {
    // OpenCV published true, then was disabled: this extension, kept by Scrypted, is now the implementer
    const fake = fakeStart();
    const pub = publishedState(true);
    const { cam, motions, logs } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start,
        { published: pub.published, reassertMs: 30, accept: pub.accept });
    try {
        cam.restart();
        fake.starts[0].options.onMotion(false);
        pub.state.value = true; // the stale true of the other detection
        await until(() => motions.length >= 2, 1000, 'a rewrite');
        assert.equal(motions[1], false);
        assert.equal(pub.state.value, false, 'the rewrite is published');
        await sleep(100);
        assert.ok(!logs.some(line => line.includes('ne suit pas')), 'a single gap is not a masking');
    } finally {
        cam.stop();
    }
});

test('camera: guard, a gap that stays is a masking, said once', async () => {
    const fake = fakeStart();
    const pub = publishedState(true);
    pub.state.accepted = false; // another extension, placed after, holds MotionSensor
    const { cam, logs } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start,
        { published: pub.published, reassertMs: 20, accept: pub.accept });
    try {
        cam.restart();
        await until(() => logs.some(line => line.includes('ne suit pas')), 1000, 'the masking line');
        await sleep(150);
        assert.equal(logs.filter(line => line.includes('ne suit pas')).length, 1);
        pub.state.value = false; // the other detection agrees again
        await until(() => logs.some(line => line.includes('de nouveau')), 1000, 'the end of the masking');
    } finally {
        cam.stop();
    }
});

test('camera: guard, nothing is written while the published motion follows', async () => {
    const fake = fakeStart();
    const pub = publishedState(false);
    const { cam, motions } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start, { published: pub.published, reassertMs: 20 });
    try {
        cam.restart();
        await sleep(150);
        assert.deepEqual(motions, [false]);
    } finally {
        cam.stop();
    }
});

test('camera: guard, stop ends it', async () => {
    const fake = fakeStart();
    const pub = publishedState(true);
    const { cam, motions } = camera({ stream: 'camera_1', connection: CONNECTION }, fake.start, { published: pub.published, reassertMs: 20 });
    cam.restart();
    cam.stop();
    const count = motions.length;
    await sleep(100);
    assert.equal(motions.length, count, 'the guard wrote after stop');
});

test('camera: guard, its default period is 30 s', () => {
    assert.equal(REASSERT_MS, 30_000);
});

test('camera: with the real client, a password change reopens with the new header', async () => {
    const srv = await fakeGo2rtc([script(async res => {
        res.write(event(true));
        await sleep(2000);
    })], stream(event(false)));
    const settings = { stream: 'camera_1', connection: { apiUrl: srv.url, username: 'essai', password: 'ancien' } };
    const { cam, motions } = camera(settings);
    try {
        cam.restart();
        await until(() => motions.includes(true), 2000, 'motion from the first stream');
        settings.connection = { ...settings.connection, password: 'nouveau' };
        cam.restart();
        await until(() => srv.hits.length >= 2, 2000, 'second request');
        assert.equal(srv.hits[1].headers.authorization, `Basic ${Buffer.from('essai:nouveau').toString('base64')}`);
        await until(() => srv.hits[0].closedAt !== undefined, 2000, 'the first connection is closed');
        assert.deepEqual(motions.slice(0, 3), [false, true, false]);
    } finally {
        cam.stop();
        await srv.close();
    }
});
