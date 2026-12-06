import assert from 'node:assert/strict';
import { test } from 'node:test';
import { motionInterfaces } from '../src/interfaces.ts';

const ADDED = ['MotionSensor', 'Settings'];

test('canMixin: a camera or a doorbell with a video stream', () => {
    assert.deepEqual(motionInterfaces('Camera', ['VideoCamera']), ADDED);
    assert.deepEqual(motionInterfaces('Doorbell', ['VideoCamera', 'Intercom']), ADDED);
});

test('canMixin: offered even when another extension already gives MotionSensor', () => {
    // A camera with OpenCV motion detection (objectdetector, its canMixin seen at koush/scrypted 3551d80):
    // Scrypted passes canMixin the interfaces of the extensions placed before this one, and removes an
    // extension from the camera when its canMixin refuses. Refusing here would drop go2rtc Motion as soon as
    // it is enabled on a camera where OpenCV is still active, which is the first step of the bench.
    const withOpenCv = ['VideoCamera', 'Camera', 'Settings', 'ObjectDetector', 'ObjectDetection:true:42', 'MotionSensor'];
    assert.deepEqual(motionInterfaces('Camera', withOpenCv), ADDED);
});

test('canMixin: other devices are not offered', () => {
    assert.equal(motionInterfaces('Light', ['OnOff']), undefined);
    assert.equal(motionInterfaces('Sensor', ['MotionSensor']), undefined);
    assert.equal(motionInterfaces('Camera', ['Camera']), undefined);
});
