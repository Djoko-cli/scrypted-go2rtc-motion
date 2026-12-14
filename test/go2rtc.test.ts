import assert from 'node:assert/strict';
import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startDoorbellClient, startMotionClient } from '../src/client.ts';
import { closedPort, recorder, sleep, until, type Recorder } from './fake-go2rtc.ts';

// End to end against a go2rtc build with the motion and doorbell APIs (GO2RTC_BIN=/path/to/go2rtc npm test).
// The HomeKit sources are invented: address 127.0.0.1:9, made-up device ids and keys. No consumer asks
// for the streams, so go2rtc opens no HomeKit session: the motion state stays unknown (null).
const bin = process.env.GO2RTC_BIN;

const USER = 'essai-utilisateur';
const PASSWORD = 'MDP-E2E-3c8d21';
const WRONG = 'MDP-FAUX-0b7a54';
const KEY = '0'.repeat(62);

async function withGo2rtc(run: (api: string) => Promise<void>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go2rtc-motion-'));
    const port = await closedPort();
    const source = (id: string, options: string) => `"homekit://127.0.0.1:9?client_id=00000000-0000-0000-0000-000000000001`
        + `&client_private=${KEY}01&device_id=00:00:00:00:00:0${id}&device_public=${KEY}02${options}"`;
    fs.writeFileSync(path.join(dir, 'go2rtc.yaml'), [
        'app: {modules: [api, streams, homekit]}',
        `api: {listen: "127.0.0.1:${port}", username: "${USER}", password: "${PASSWORD}", local_auth: true}`,
        'streams:',
        `  camera_1: ${source('1', '#motion=1#doorbell=1#keepalive=600')}`,
        `  camera_2: ${source('2', '')}`,
        `  camera_3: ${source('3', '#motion=1')}`,
        '',
    ].join('\n'));
    const go2rtc: ChildProcess = spawn(bin!, ['-c', path.join(dir, 'go2rtc.yaml')], { stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    go2rtc.stdout!.on('data', d => logs += d);
    go2rtc.stderr!.on('data', d => logs += d);
    try {
        await until(() => logs.includes('[api] listen'), 5000, 'go2rtc API listening');
        await run(`http://127.0.0.1:${port}`);
        assert.ok(!logs.includes('[homekit]'), `go2rtc opened a HomeKit session:\n${logs}`);
    } finally {
        go2rtc.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

async function follow(api: string, stream: string, password: string, run: (rec: Recorder) => Promise<void>) {
    const rec = recorder();
    const client = startMotionClient({ apiUrl: api, stream, username: USER, password, onMotion: rec.onMotion, log: rec.log });
    try {
        await run(rec);
    } finally {
        client.stop();
    }
}

test('go2rtc: the real motion API, unknown state, 401 and 404', { skip: !bin && 'GO2RTC_BIN absent', timeout: 30000 }, async () => {
    await withGo2rtc(async api => {
        await follow(api, 'camera_1', PASSWORD, async rec => {
            await until(() => rec.motions.length > 0, 3000, 'first motion');
            await sleep(200);
            assert.deepEqual(rec.motions, [false], 'null gives false');
            assert.ok(rec.logs.some(line => line.includes('ouvert')), rec.logs.join('\n'));
        });
        await follow(api, 'camera_1', WRONG, async rec => {
            await until(() => rec.logs.some(line => line.includes('401')), 3000, '401 line');
            assert.ok(!rec.logs.join('\n').includes(WRONG), 'the password was found in the log');
        });
        await follow(api, 'camera_2', PASSWORD, async rec => {
            await until(() => rec.logs.some(line => line.includes('404')), 3000, '404 line');
            assert.ok(rec.logs.some(line => line.includes('no homekit source with #motion=1')), rec.logs.join('\n'));
        });
        await follow(api, 'camera_9', PASSWORD, async rec => {
            await until(() => rec.logs.some(line => line.includes('404')), 3000, '404 line');
            assert.ok(rec.logs.some(line => line.includes('stream not found')), rec.logs.join('\n'));
        });
    });
});

test('go2rtc: the real doorbell API, unknown state, 401 and 404', { skip: !bin && 'GO2RTC_BIN absent', timeout: 30000 }, async () => {
    await withGo2rtc(async api => {
        const doorbell = async (stream: string, password: string, run: (r: { logs: string[]; presses: () => number; ends: () => number }) => Promise<void>) => {
            const logs: string[] = [];
            let presses = 0;
            let ends = 0;
            const client = startDoorbellClient({
                apiUrl: api, stream, username: USER, password,
                onPress: () => void presses++, onEnd: () => void ends++, log: message => void logs.push(message),
            });
            try {
                await run({ logs, presses: () => presses, ends: () => ends });
            } finally {
                client.stop();
            }
        };
        await doorbell('camera_1', PASSWORD, async r => {
            await until(() => r.logs.some(line => line.includes('ne suit pas')), 3000, 'unknown state line');
            assert.ok(r.logs.some(line => line.includes('ouvert')), r.logs.join('\n'));
            assert.equal(r.presses(), 0);
        });
        await doorbell('camera_1', WRONG, async r => {
            await until(() => r.logs.some(line => line.includes('401')), 3000, '401 line');
            assert.ok(!r.logs.join('\n').includes(WRONG), 'the password was found in the log');
        });
        await doorbell('camera_3', PASSWORD, async r => {
            await until(() => r.logs.some(line => line.includes('404')), 3000, '404 line');
            assert.ok(r.logs.some(line => line.includes('no homekit source with #doorbell=1')), r.logs.join('\n'));
        });
        await follow(api, 'camera_1', PASSWORD, async rec => {
            await until(() => rec.motions.length > 0, 3000, 'motion of the doorbell camera');
            assert.deepEqual(rec.motions, [false], 'the motion API is unchanged by the doorbell option');
        });
    });
});
