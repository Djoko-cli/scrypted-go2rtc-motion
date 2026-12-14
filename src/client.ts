import http from 'node:http';
import https from 'node:https';
import { authorization, doorbellUrl, motionUrl, PASSWORD_TITLE, USERNAME_TITLE } from './config.ts';
import { SseParser, type SseEvent } from './sse.ts';

// Clients of the go2rtc event APIs, server-sent events streams with ": ping" every 15 s:
// - motion: GET <api>/api/homekit/motion?src=<stream>, "event: motion" + "data: {"motion":true|false|null}".
//   The motion is false as soon as the state is unknown: null, a cut, no data at all for silenceMs.
// - doorbell: GET <api>/api/homekit/doorbell?src=<stream>, "event: state" + "data: {"state":"subscribed"|"unknown"}"
//   first, then "event: press" + "data: {"press":"single","value":0,"time":"…"}" for each press.
// One connection core for both (startEventClient): retries, silence, errors, credentials.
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

export interface DoorbellClientOptions {
    apiUrl: string;
    stream: string;
    username: string;
    password: string;
    onPress: () => void; // each press, whatever its kind
    onEnd: () => void; // the connection ended: a press could be missed until the next one opens
    log: (message: string) => void;
    timings?: Partial<typeof DEFAULTS>;
}

export type DoorbellClient = MotionClient;

// What the connection core needs from one API.
interface EventClientOptions {
    url: URL;
    stream: string;
    username: string;
    password: string;
    log: (message: string) => void;
    timings?: Partial<typeof DEFAULTS>;
    events: string[]; // event names of this API: the first one received opens the stream
    subject: string; // what the API gives, in the messages: « pas de <subject> pour le flux »
    lost: string; // the effect of a cut, in the messages: « connexion d'événements perdue : <lost> »
    onEvent: (sse: SseEvent, report: (kind: string, message: string) => void) => void;
    onEnd: () => void; // each end of a connection, before the next attempt
}

const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;

// one printable line of at most 120 characters, for a text that comes from the server: control and format
// characters (bidi controls included) and line or paragraph separators become a space, so it cannot forge a line
const oneLine = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 120);

// a stream that grows this much without ending an event is broken (a go2rtc event is a few dozen bytes)
const MAX_PENDING = 65_536;

export function startMotionClient(options: MotionClientOptions): MotionClient {
    let last: boolean | undefined; // last value given to onMotion
    let stateUnknown = false; // the last state given by go2rtc was null
    const { stream } = options;

    const motion = (detected: boolean) => {
        if (last === detected) return;
        last = detected;
        options.onMotion(detected);
    };

    return startEventClient({
        url: motionUrl(options.apiUrl, stream),
        stream,
        username: options.username,
        password: options.password,
        log: options.log,
        timings: options.timings,
        events: ['motion'],
        subject: 'mouvement',
        lost: 'mouvement à faux',
        onEnd: () => motion(false),
        onEvent: (sse, report) => {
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
        },
    });
}

// The doorbell: each "press" event is a press, even with an unreadable body (the event name is enough: a
// press dropped for its body would be a press lost). The state "unknown" means that go2rtc does not follow
// the button: logged once, until it is followed again.
export function startDoorbellClient(options: DoorbellClientOptions): DoorbellClient {
    let subscribed: boolean | undefined; // last state given by go2rtc
    const { stream } = options;

    return startEventClient({
        url: doorbellUrl(options.apiUrl, stream),
        stream,
        username: options.username,
        password: options.password,
        log: options.log,
        timings: options.timings,
        events: ['state', 'press'],
        subject: 'sonnette',
        lost: 'appui non suivi',
        onEnd: options.onEnd,
        onEvent: (sse, report) => {
            let data: any;
            try {
                data = JSON.parse(sse.data);
            } catch {
                data = undefined;
            }
            if (sse.event === 'press') {
                if (typeof data?.press !== 'string') report('unreadable press', 'message d\'appui illisible : compté comme un appui');
                options.onPress();
                return;
            }
            const state = data?.state;
            if (state === 'subscribed') {
                if (subscribed !== true) options.log(`go2rtc suit l'appui de la sonnette (${stream})`);
                subscribed = true;
            }
            else if (state === 'unknown') {
                if (subscribed !== false) options.log(`go2rtc ne suit pas l'appui de la sonnette du flux « ${stream} » : un appui ne serait pas vu. `
                    + 'go2rtc ne le suit que tant qu\'un consommateur tient le flux, et seulement si la caméra accepte l\'abonnement (journal de go2rtc).');
                subscribed = false;
            }
            else {
                report('unreadable state', 'message d\'état de la sonnette illisible');
            }
        },
    });
}

function startEventClient(options: EventClientOptions): MotionClient {
    const timings = { ...DEFAULTS, ...options.timings };
    const { stream, url } = options;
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
    let reported = ''; // kind of the last failure logged: the same failure again is not logged, until a stream works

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

    // ends the connection `id` (if it is still the current one), onEnd, next attempt after `delay`
    const end = (id: number, delay: number) => {
        if (stopped || id !== attempt) return;
        attempt++;
        clearTimers();
        const old = request;
        request = undefined;
        old?.destroy();
        options.onEnd();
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

    const onEvent = (opened: { done: boolean }, sse: SseEvent) => {
        if (stopped || !options.events.includes(sse.event)) return; // stopped: by a callback, during this chunk
        if (!opened.done) {
            opened.done = true;
            wait = timings.retryInitialMs;
            reported = '';
            options.log(options.subject === 'mouvement'
                ? `flux d'événements de go2rtc ouvert (${stream})`
                : `flux d'événements de go2rtc ouvert (${stream}, ${options.subject})`);
        }
        options.onEvent(sse, report);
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
                for (const sse of parser.push(chunk)) onEvent(opened, sse);
                if (parser.pending > MAX_PENDING)
                    fail(id, 'oversize', delay => `flux de go2rtc illisible (plus de 64 Ko sans fin d'événement) : connexion relancée, nouvel essai dans ${delay}`);
            });
            const lost = () => {
                fail(id, 'lost', delay => `connexion d'événements perdue : ${options.lost}, nouvel essai dans ${delay}`);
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
                report(`404 ${reason}`, `go2rtc : pas de ${options.subject} pour le flux « ${stream} » (404 : ${reason}) ; `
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
