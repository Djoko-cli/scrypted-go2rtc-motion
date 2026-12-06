import { startMotionClient, type MotionClient, type MotionClientOptions } from './client.ts';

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
}

// The motion of one camera: one event stream, reopened with the current settings at each restart.
export class CameraMotion {
    private readonly options: CameraMotionOptions;
    private client?: MotionClient;

    constructor(options: CameraMotionOptions) {
        this.options = options;
    }

    // motion false until the first event of the new stream
    restart(): void {
        this.stopClient();
        this.options.setMotion(false);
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
                this.options.log(detected ? 'mouvement détecté' : 'fin du mouvement');
                this.options.setMotion(detected);
            },
            log: this.options.log,
        });
    }

    stop(): void {
        this.stopClient();
        this.options.setMotion(false);
    }

    private stopClient() {
        this.client?.stop();
        this.client = undefined;
    }
}
