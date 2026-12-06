import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CameraMotion, type Connection } from '../src/camera.ts';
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

function camera(settings: { stream: string; connection: Connection }, start?: (o: MotionClientOptions) => MotionClient) {
    const motions: boolean[] = [];
    const logs: string[] = [];
    const cam = new CameraMotion({
        stream: () => settings.stream,
        connection: () => settings.connection,
        setMotion: detected => void motions.push(detected),
        log: message => void logs.push(message),
        start,
    });
    return { cam, motions, logs };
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
