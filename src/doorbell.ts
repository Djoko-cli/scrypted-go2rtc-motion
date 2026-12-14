import type { Connection } from './camera.ts';
import { startDoorbellClient, type DoorbellClient, type DoorbellClientOptions } from './client.ts';

export const PULSE_MS = 1_000; // a press: binaryState true for this long
export const GAP_MS = 100; // false for this long between two presses

export interface CameraDoorbellOptions {
    stream: () => string; // setting of the camera
    connection: () => Connection; // settings of the extension
    setPressed: (pressed: boolean) => void; // binaryState
    log: (message: string) => void;
    start?: (options: DoorbellClientOptions) => DoorbellClient; // tests
    pulseMs?: number; // tests
    gapMs?: number; // tests
}

// The doorbell button of one camera, as the BinarySensor that the HomeKit plugin of Scrypted reads: it rings
// once for each event it sees while binaryState is true (plugins/homekit/src/types/doorbell.ts, v0.150.0), and
// the server notifies every write, even an equal one (server/src/state.ts). So:
// - a press writes true, then false after PULSE_MS;
// - true is never written over true: a press during the pulse writes false first, then true after GAP_MS,
//   never in the same turn of the event loop; presses during that gap wait their turn, each rings once;
// - a cut of the connection, a restart or a stop writes false and forgets the waiting presses: a press is
//   never replayed when the connection comes back.
export class CameraDoorbell {
    private readonly options: CameraDoorbellOptions;
    private client?: DoorbellClient;
    private pressed = false; // the last value written
    private timer?: NodeJS.Timeout; // end of the pulse, or end of the gap
    private inGap = false;
    private waiting = 0; // presses received during the gap, after the one it leads to

    constructor(options: CameraDoorbellOptions) {
        this.options = options;
    }

    restart(): void {
        this.stopClient();
        this.reset(true);
        const stream = this.options.stream().trim();
        if (!stream) {
            this.options.log('go2rtc Motion : nom du flux go2rtc non renseigné dans les réglages de la caméra (sonnette)');
            return;
        }
        const start = this.options.start ?? startDoorbellClient;
        this.client = start({
            ...this.options.connection(),
            stream,
            onPress: () => this.press(),
            onEnd: () => this.reset(false),
            log: this.options.log,
        });
    }

    stop(): void {
        this.stopClient();
        this.reset(true);
    }

    // one line per press: its time in the camera console situates a missing ring
    private press() {
        this.options.log('appui sur la sonnette');
        if (this.inGap) {
            this.waiting++;
            return;
        }
        if (this.pressed) {
            clearTimeout(this.timer);
            this.write(false);
            this.gap();
            return;
        }
        this.ring();
    }

    private ring() {
        this.inGap = false;
        this.write(true);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.write(false);
            if (this.waiting > 0) {
                this.waiting--;
                this.gap();
            }
        }, this.options.pulseMs ?? PULSE_MS);
    }

    private gap() {
        this.inGap = true;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.ring();
        }, this.options.gapMs ?? GAP_MS);
    }

    // false, the pulse and the waiting presses dropped; `force` writes false even if it is the last value
    private reset(force: boolean) {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.inGap = false;
        this.waiting = 0;
        if (force || this.pressed) this.write(false);
    }

    private write(pressed: boolean) {
        this.pressed = pressed;
        this.options.setPressed(pressed);
    }

    private stopClient() {
        this.client?.stop();
        this.client = undefined;
    }
}
