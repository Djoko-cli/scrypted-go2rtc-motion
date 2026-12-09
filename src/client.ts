import http from 'node:http';
import https from 'node:https';
import { authorization, motionUrl, PASSWORD_TITLE, USERNAME_TITLE } from './config.ts';
import { SseParser, type SseEvent } from './sse.ts';

// Client of the go2rtc motion API: GET <api>/api/homekit/motion?src=<stream>, a server-sent events stream
// ("event: motion" + "data: {"motion":true|false|null}", then ": ping" every 15 s).
// The motion is false as soon as the state is unknown: null, a cut, no data at all for silenceMs.
// The credentials travel only in the Authorization header. A log line never holds the URL with them,
// nor an error message (only the error code), nor a header.

export const DEFAULTS = {
    silenceMs: 45_000, // no byte at all for this long, three go2rtc pings: the connection is dead
    retryInitialMs: 1_000, // first wait after a failure, doubled at each new failure
    retryMaxMs: 60_000,
    notFoundRetryMs: 60_000, // 404: the stream has no homekit source with #motion=1, retried slowly
};

export interface MotionClientOptions {
    apiUrl: string;
    stream: string;
    username: string;
    password: string;
    onMotion: (detected: boolean) => void;
    log: (message: string) => void;
    timings?: Partial<typeof DEFAULTS>;
}

export interface MotionClient {
    stop(): void;
}

const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;

// one printable line of at most 120 characters, for a text that comes from the server: control and format
// characters (bidi controls included) and line or paragraph separators become a space, so it cannot forge a line
const oneLine = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 120);

// a stream that grows this much without ending an event is broken (a go2rtc event is a few dozen bytes)
const MAX_PENDING = 65_536;

export function startMotionClient(options: MotionClientOptions): MotionClient {
    const timings = { ...DEFAULTS, ...options.timings };
    const { stream } = options;
    const url = motionUrl(options.apiUrl, stream);
    const auth = authorization(options.username, options.password);
    const transport = url.protocol === 'https:' ? https : http;

    // what a text from the server must not carry into the log: the Authorization header, its base64 part and
    // the password (a server can send the request back), longest first so a long form goes before its parts
    const secrets = [
        auth, auth?.slice('Basic '.length),
        options.password && `${options.username}:${options.password}`,
        options.password && Buffer.from(options.password, 'utf8').toString('base64'),
        options.password,
    ].filter((secret): secret is string => !!secret).sort((a, b) => b.length - a.length);
    const scrub = (text: string) => secrets.reduce((out, secret) => out.split(secret).join('…'), text);

    let stopped = false;
    let attempt = 0; // number of the current connection; the events of an older one are ignored
    let request: http.ClientRequest | undefined;
    let retryTimer: NodeJS.Timeout | undefined;
    let silenceTimer: NodeJS.Timeout | undefined;
    let lastData = 0; // performance.now() of the last data received, or of the request
    let wait = timings.retryInitialMs; // wait before the next attempt after a failure
    let last: boolean | undefined; // last value given to onMotion
    let reported = ''; // kind of the last failure logged: the same failure again is not logged, until a stream works
    let stateUnknown = false; // the last state given by go2rtc was null

    const motion = (detected: boolean) => {
        if (stopped || last === detected) return;
        last = detected;
        options.onMotion(detected);
    };

    const report = (kind: string, message: string) => {
        if (reported === kind) return;
        reported = kind;
        options.log(message);
    };

    const clearTimers = () => {
        clearTimeout(silenceTimer);
        clearTimeout(retryTimer);
        silenceTimer = retryTimer = undefined;
    };

    // ends the connection `id` (if it is still the current one), motion false, next attempt after `delay`
    const end = (id: number, delay: number) => {
        if (stopped || id !== attempt) return;
        attempt++;
        clearTimers();
        const old = request;
        request = undefined;
        old?.destroy();
        motion(false);
        retryTimer = setTimeout(connect, delay);
    };

    // a failure that waits longer each time it repeats
    const fail = (id: number, kind: string, message: (delay: string) => string) => {
        if (stopped || id !== attempt) return;
        const delay = wait;
        wait = Math.min(wait * 2, timings.retryMaxMs);
        report(kind, message(seconds(delay)));
        end(id, delay);
    };

    // A deadline that the data moves without touching the timer: a line received only notes its time, and the
    // timer is armed again only when it fires before the deadline, at most once per silenceMs. A camera that
    // repeats the same value every second (seen at the phase 1 bench) arms no timer.
    const armSilence = (id: number) => {
        lastData = performance.now();
        if (!silenceTimer) watchSilence(id, timings.silenceMs);
    };

    const watchSilence = (id: number, after: number) => {
        silenceTimer = setTimeout(() => {
            silenceTimer = undefined;
            if (stopped || id !== attempt) return;
            const idle = performance.now() - lastData;
            if (idle < timings.silenceMs) {
                watchSilence(id, Math.max(1, timings.silenceMs - idle));
                return;
            }
            fail(id, 'silence', delay => `aucune donnée de go2rtc depuis ${seconds(timings.silenceMs)} : connexion relancée, nouvel essai dans ${delay}`);
        }, after);
    };

    const onEvent = (id: number, opened: { done: boolean }, sse: SseEvent) => {
        if (sse.event !== 'motion') return;
        if (!opened.done) {
            opened.done = true;
            wait = timings.retryInitialMs;
            reported = '';
            options.log(`flux d'événements de go2rtc ouvert (${stream})`);
        }
        let value: unknown;
        try {
            value = JSON.parse(sse.data)?.motion;
        } catch {
            value = undefined;
        }
        if (value === null) {
            if (!stateUnknown) {
                stateUnknown = true;
                options.log(`go2rtc ne connaît pas l'état du mouvement du flux « ${stream} » (null) : mouvement à faux. `
                    + 'go2rtc ne le connaît que tant qu\'un consommateur tient le flux, le prébuffer de Scrypted par exemple.');
            }
        }
        else if (value === true || value === false) {
            if (stateUnknown) {
                stateUnknown = false;
                options.log(`état du mouvement de nouveau connu (${stream})`);
            }
        }
        else {
            report('unreadable', 'message de mouvement illisible : mouvement à faux');
        }
        motion(value === true);
    };

    const onResponse = (id: number, res: http.IncomingMessage) => {
        const code = res.statusCode ?? 0;
        const type = String(res.headers['content-type'] ?? '');

        if (code === 200 && type.startsWith('text/event-stream')) {
            const parser = new SseParser();
            const opened = { done: false };
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
                if (stopped || id !== attempt) return;
                armSilence(id);
                for (const sse of parser.push(chunk)) onEvent(id, opened, sse);
                if (parser.pending > MAX_PENDING)
                    fail(id, 'oversize', delay => `flux de go2rtc illisible (plus de 64 Ko sans fin d'événement) : connexion relancée, nouvel essai dans ${delay}`);
            });
            const lost = () => {
                fail(id, 'lost', delay => `connexion d'événements perdue : mouvement à faux, nouvel essai dans ${delay}`);
            };
            res.on('end', lost);
            res.on('close', lost);
            res.on('error', lost);
            return;
        }

        // other answers: the body is read for the reason of a 404 (a short text from go2rtc)
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
            if (body.length < 200) body += chunk;
        });
        const done = () => {
            if (stopped || id !== attempt) return;
            if (code === 404) {
                const reason = oneLine(scrub(body));
                report(`404 ${reason}`, `go2rtc : pas de mouvement pour le flux « ${stream} » (404 : ${reason}) ; `
                    + `nouvel essai toutes les ${seconds(timings.notFoundRetryMs)}`);
                end(id, timings.notFoundRetryMs);
            }
            else if (code === 401) {
                fail(id, '401', delay => `go2rtc refuse l'authentification (401) : vérifier « ${USERNAME_TITLE} » `
                    + `et « ${PASSWORD_TITLE} » dans les réglages de l'extension go2rtc Motion ; nouvel essai dans ${delay}`);
            }
            else if (code === 200) {
                fail(id, 'type', delay => `go2rtc a répondu sans flux d'événements (type ${oneLine(scrub(type)) || 'absent'}) ; nouvel essai dans ${delay}`);
            }
            else {
                fail(id, `status ${code}`, delay => `go2rtc a répondu ${code} ; nouvel essai dans ${delay}`);
            }
        };
        res.on('end', done);
        res.on('close', done);
        res.on('error', done);
    };

    function connect() {
        if (stopped) return;
        const id = ++attempt;
        const headers: Record<string, string> = { 'Accept': 'text/event-stream', 'Cache-Control': 'no-cache' };
        if (auth) headers['Authorization'] = auth;

        const req = transport.request(url, { method: 'GET', headers, agent: false });
        request = req;
        armSilence(id);
        req.on('response', res => {
            if (stopped || id !== attempt) {
                res.destroy();
                return;
            }
            onResponse(id, res);
        });
        req.on('error', (e: NodeJS.ErrnoException) => {
            // the code only (ECONNREFUSED…): the message of an error is not logged
            const cause = typeof e.code === 'string' && /^[A-Z0-9_]+$/.test(e.code) ? e.code : 'erreur réseau';
            fail(id, `error ${cause}`, delay => `connexion à go2rtc impossible (${cause}) : nouvel essai dans ${delay}`);
        });
        req.end();
    }

    connect();

    return {
        stop() {
            if (stopped) return;
            stopped = true;
            clearTimers();
            request?.destroy();
            request = undefined;
        },
    };
}
