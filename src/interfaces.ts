import type { ScryptedDeviceType, ScryptedInterface } from '@scrypted/sdk';

// Values of the SDK enums, typed against them: tsc refuses a literal that differs from the enum value.
// (The SDK cannot be loaded outside Scrypted, so the tests use these literals.)
const CAMERA: `${ScryptedDeviceType.Camera}` = 'Camera';
const DOORBELL: `${ScryptedDeviceType.Doorbell}` = 'Doorbell';
const VIDEO_CAMERA: `${ScryptedInterface.VideoCamera}` = 'VideoCamera';
const MOTION_SENSOR: `${ScryptedInterface.MotionSensor}` = 'MotionSensor';
const BINARY_SENSOR: `${ScryptedInterface.BinarySensor}` = 'BinarySensor';
const SETTINGS: `${ScryptedInterface.Settings}` = 'Settings';

// canMixin. Scrypted passes the interfaces of the device and of the extensions placed before this one,
// and removes an extension from the device when canMixin refuses it. So a MotionSensor already given by
// another extension (OpenCV) is not a reason to refuse: go2rtc Motion would be dropped as soon as it is
// enabled on a camera where OpenCV is still active. Placed after it, this extension is the one whose
// motionDetected the camera publishes (Scrypted keeps the outermost implementer).
// On a doorbell, BinarySensor too: the doorbell button, which the HomeKit plugin publishes as the doorbell
// (its probe for the Doorbell type asks for BinarySensor).
export function motionInterfaces(type: string, interfaces: string[]): string[] | undefined {
    if (type !== CAMERA && type !== DOORBELL) return undefined;
    if (!interfaces.includes(VIDEO_CAMERA)) return undefined;
    return type === DOORBELL ? [MOTION_SENSOR, BINARY_SENSOR, SETTINGS] : [MOTION_SENSOR, SETTINGS];
}

export function isDoorbell(type: string | undefined): boolean {
    return type === DOORBELL;
}
