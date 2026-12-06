import http from 'node:http';
import type net from 'node:net';

// Fake go2rtc motion API. Status lines, headers and bodies are copied from the real answers of the
// prototype build (9317deb), traced with curl on 06/12/2026: .superpowers/trace-go2rtc/captures.txt.

export function event(motion: boolean | null): string {
    return `event: motion\ndata: {"motion":${motion === null ? 'null' : motion}}\n\n`;
}

export const PING = ': ping\n\n';

export interface Hit {
    url: string;
    headers: http.IncomingHttpHeaders;
    at: number; // performance.now() at the request
    closedAt?: number; // performance.now() when the connection closed
}

export type Behavior = (res: http.ServerResponse, hit: Hit) => void;

export function openStream(res: http.ServerResponse) {
    res.writeHead(200, { 'Cache-Control': 'no-cache', 'Content-Type': 'text/event-stream' });
    res.flushHeaders();
}

// 200, then the given chunks, then the connection stays open
export function stream(...chunks: string[]): Behavior {
    return res => {
        openStream(res);
        for (const chunk of chunks) res.write(chunk);
    };
}

// 200, then a script of writes and waits
export function script(run: (res: http.ServerResponse, hit: Hit) => Promise<void>): Behavior {
    return (res, hit) => {
        openStream(res);
        run(res, hit).catch(() => { });
    };
}

export function unauthorized(): Behavior {
    return res => {
        res.writeHead(401, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Www-Authenticate': 'Basic realm="go2rtc"',
            'X-Content-Type-Options': 'nosniff',
        });
        res.end('Unauthorized\n');
    };
}

export function notFound(reason = 'no homekit source with #motion=1'): Behavior {
    return res => {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        res.end(`${reason}\n`);
    };
}

export function status(code: number, contentType = 'text/plain; charset=utf-8'): Behavior {
    return res => {
        res.writeHead(code, { 'Content-Type': contentType });
        res.end('x\n');
    };
}

// the connection is cut before any answer
export function drop(): Behavior {
    return res => res.socket?.destroy();
}

// the request is accepted and never answered
export function hold(): Behavior {
    return () => { };
}

export interface FakeGo2rtc {
    url: string;
    hits: Hit[];
    close(): Promise<void>;
}

// One behavior per request, in order; the fallback serves the requests beyond the list.
export async function fakeGo2rtc(behaviors: Behavior[], fallback: Behavior = hold()): Promise<FakeGo2rtc> {
    const hits: Hit[] = [];
    const sockets = new Set<net.Socket>();
    const server = http.createServer((req, res) => {
        const hit: Hit = { url: req.url ?? '', headers: req.headers, at: performance.now() };
        hits.push(hit);
        req.socket.on('close', () => hit.closedAt = performance.now());
        (behaviors[hits.length - 1] ?? fallback)(res, hit);
    });
    server.on('connection', socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    return {
        url: `http://127.0.0.1:${port}`,
        hits,
        close: () => new Promise<void>(resolve => {
            for (const socket of sockets) socket.destroy();
            server.close(() => resolve());
        }),
    };
}

// A port where nothing listens: bound, then released.
export async function closedPort(): Promise<number> {
    const server = http.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>(resolve => server.close(() => resolve()));
    return port;
}

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function until(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
    const end = performance.now() + timeoutMs;
    while (!condition()) {
        if (performance.now() > end) throw new Error(`timeout after ${timeoutMs} ms: ${what}`);
        await sleep(5);
    }
}

export interface Recorder {
    motions: boolean[];
    times: number[];
    logs: string[];
    onMotion(detected: boolean): void;
    log(message: string): void;
}

export function recorder(): Recorder {
    const r: Recorder = {
        motions: [],
        times: [],
        logs: [],
        onMotion: detected => {
            r.motions.push(detected);
            r.times.push(performance.now());
        },
        log: message => {
            r.logs.push(message);
        },
    };
    return r;
}
