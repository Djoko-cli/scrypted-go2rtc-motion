import sdk, {
    BinarySensor, MixinDeviceBase, MixinDeviceOptions, MixinProvider, MotionSensor, ScryptedDeviceBase, ScryptedDeviceType,
    ScryptedInterface, Setting, Settings, SettingValue, WritableDeviceState,
} from '@scrypted/sdk';
import { CameraMotion } from './camera.ts';
import { CameraDoorbell } from './doorbell.ts';
import { isDoorbell, motionInterfaces } from './interfaces.ts';
import { cameraSettings, cameraStream, connection, extensionSettings, putCameraSetting, putExtensionSetting } from './settings.ts';

// Glue to Scrypted; the behavior lives in the modules above, tested outside Scrypted.

class MotionMixin extends MixinDeviceBase<Settings> implements MotionSensor, BinarySensor, Settings {
    private readonly provider: MotionProvider;
    private readonly motion: CameraMotion;
    private readonly doorbell?: CameraDoorbell; // a camera of type Doorbell: its button, as binaryState

    constructor(options: MixinDeviceOptions<Settings>, provider: MotionProvider) {
        super(options);
        this.provider = provider;
        this.motion = new CameraMotion({
            stream: () => cameraStream(this.storage),
            connection: () => connection(this.provider.storage),
            // written every time, never compared with the camera state first: that state comes back
            // asynchronously, and Scrypted drops a write while another extension, placed after this one,
            // implements MotionSensor; the guard of CameraMotion rewrites the value when the published motion differs
            setMotion: detected => {
                this.motionDetected = detected;
            },
            log: message => this.console.log(message),
            published: () => sdk.systemManager.getDeviceById<MotionSensor>(this.id)?.motionDetected,
        });
        if (this.mixinDeviceInterfaces.includes(ScryptedInterface.MotionSensor)) {
            this.console.warn('go2rtc Motion : une extension placée avant celle-ci donne déjà MotionSensor (détection OpenCV par exemple). '
                + 'Le mouvement de la caméra est celui de go2rtc Motion ; couper l\'autre détection libère le NAS.');
        }
        this.motion.restart();

        // canMixin gave BinarySensor on a doorbell only; a change of type makes Scrypted build the mixin again
        if (isDoorbell(this.type)) {
            this.doorbell = new CameraDoorbell({
                stream: () => cameraStream(this.storage),
                connection: () => connection(this.provider.storage),
                setPressed: pressed => {
                    this.binaryState = pressed;
                },
                log: message => this.console.log(message),
            });
            this.doorbell.restart();
        }
    }

    async getSettings(): Promise<Setting[]> {
        const settings: Setting[] = this.mixinDeviceInterfaces.includes(ScryptedInterface.Settings)
            ? await this.mixinDevice.getSettings()
            : [];
        settings.push(...cameraSettings(this.storage));
        return settings;
    }

    async putSetting(key: string, value: SettingValue): Promise<void> {
        if (putCameraSetting(this.storage, key, value)) {
            this.restart();
            this.onDeviceEvent(ScryptedInterface.Settings, undefined).catch(() => { });
            return;
        }
        return this.mixinDevice.putSetting(key, value);
    }

    restart() {
        this.motion.restart();
        this.doorbell?.restart();
    }

    release() {
        this.motion.stop();
        this.doorbell?.stop();
        this.provider.forget(this);
        super.release();
    }
}

class MotionProvider extends ScryptedDeviceBase implements MixinProvider, Settings {
    // not named `mixins`: ScryptedDeviceBase already has that state property (the mixin ids of the device)
    private readonly cameras = new Set<MotionMixin>();

    async getSettings(): Promise<Setting[]> {
        return extensionSettings(this.storage);
    }

    async putSetting(key: string, value: SettingValue): Promise<void> {
        if (!putExtensionSetting(this.storage, key, value)) return;
        for (const mixin of this.cameras) mixin.restart();
        this.onDeviceEvent(ScryptedInterface.Settings, undefined).catch(() => { });
    }

    async canMixin(type: ScryptedDeviceType, interfaces: string[]): Promise<string[] | null | undefined> {
        return motionInterfaces(type, interfaces);
    }

    async getMixin(mixinDevice: any, mixinDeviceInterfaces: ScryptedInterface[], mixinDeviceState: WritableDeviceState) {
        const mixin = new MotionMixin({
            mixinDevice,
            mixinDeviceInterfaces,
            mixinDeviceState,
            mixinProviderNativeId: this.nativeId,
        }, this);
        this.cameras.add(mixin);
        return mixin;
    }

    async releaseMixin(id: string, mixinDevice: any) {
        await mixinDevice.release();
    }

    forget(mixin: MotionMixin) {
        this.cameras.delete(mixin);
    }
}

export default new MotionProvider();
