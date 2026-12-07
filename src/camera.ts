import { startMotionClient, type MotionClient, type MotionClientOptions } from './client.ts';

export const REASSERT_MS = 30_000; // period of the guard

export interface Connection {
    apiUrl: string;
    username: string;
    password: string;
}

export interface CameraMotionOptions {
    stream: () => string; // setting of the camera
    connection: () => Connection; // settings of the extension
    setMotion: (detected: boolean) => void;
    log: (message: string) => void;
    start?: (options: MotionClientOptions) => MotionClient; // tests
    published?: () => boolean | undefined; // motion the camera publishes, read by the guard
    reassertMs?: number; // tests
}

// The motion of one camera: one event stream, reopened with the current settings at each restart.
// A guard compares, every 30 s, the motion the camera publishes with the value of this extension. Scrypted keeps an
// extension as it is when an extension placed after it is removed: the value that one left (true, say) would stay
// until the camera changes state. The guard rewrites it. A gap that stays after the rewrite means that another
// extension, placed after this one, holds MotionSensor: said once.
export class CameraMotion {
    private readonly options: CameraMotionOptions;
    private client?: MotionClient;
    private guard?: NodeJS.Timeout;
    private wanted = false; // the last value of this extension
    private gaps = 0;
    private masked = false;

    constructor(options: CameraMotionOptions) {
        this.options = options;
    }

    // motion false until the first event of the new stream
    restart(): void {
        this.stopClient();
        this.set(false);
        const stream = this.options.stream().trim();
        if (!stream) {
            this.options.log('go2rtc Motion : nom du flux go2rtc non renseigné dans les réglages de la caméra');
            return;
        }
        const start = this.options.start ?? startMotionClient;
        this.client = start({
            ...this.options.connection(),
            stream,
            // one line per change: its time in the camera console measures the delay after the camera
            onMotion: detected => {
                // the first state of a stream equal to the false of the restart: nothing new to write or log
                if (detected === this.wanted) return;
                this.options.log(detected ? 'mouvement détecté' : 'fin du mouvement');
                this.set(detected);
            },
            log: this.options.log,
        });
        if (this.options.published)
            this.guard = setInterval(() => this.check(), this.options.reassertMs ?? REASSERT_MS);
    }

    stop(): void {
        this.stopClient();
        this.set(false);
    }

    private set(detected: boolean) {
        this.wanted = detected;
        this.options.setMotion(detected);
    }

    private check() {
        if (!!this.options.published!() === this.wanted) {
            this.gaps = 0;
            if (this.masked) {
                this.masked = false;
                this.options.log('le mouvement publié par la caméra suit de nouveau go2rtc Motion');
            }
            return;
        }
        this.gaps++;
        if (this.gaps >= 2 && !this.masked) {
            this.masked = true;
            this.options.log('le mouvement publié par la caméra ne suit pas go2rtc Motion : une autre extension placée après celle-ci '
                + 'fixe motionDetected (détection OpenCV par exemple). Couper l\'autre détection.');
        }
        this.options.setMotion(this.wanted);
    }

    private stopClient() {
        this.client?.stop();
        this.client = undefined;
        clearInterval(this.guard);
        this.guard = undefined;
    }
}
