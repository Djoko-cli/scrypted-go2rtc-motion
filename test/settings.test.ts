import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    cameraSettings, cameraStream, connection, extensionSettings, putCameraSetting, putExtensionSetting, STREAM_KEY, type Store,
} from '../src/settings.ts';

function store(initial: Record<string, string> = {}): Store & { items: Map<string, string> } {
    const items = new Map(Object.entries(initial));
    return {
        items,
        getItem: key => items.get(key) ?? null,
        setItem: (key, value) => void items.set(key, value),
    };
}

const SECRET = 'MDP-REGLAGE-5e1f0a';

test('E10 settings: the extension settings, with the default API address', () => {
    const settings = extensionSettings(store());
    assert.deepEqual(settings.map(s => s.key), ['apiUrl', 'username', 'password']);
    assert.equal(settings[0].value, 'http://127.0.0.1:1984');
    assert.equal(settings[2].type, 'password');
});

test('E10 settings: the stored values are shown, except the password', () => {
    const s = store({ apiUrl: 'http://192.0.2.1:1984', username: 'essai', password: SECRET });
    const settings = extensionSettings(s);
    assert.equal(settings[0].value, 'http://192.0.2.1:1984');
    assert.equal(settings[1].value, 'essai');
    assert.equal(s.items.get('password'), SECRET, 'witness: the password is stored');
    assert.ok(!JSON.stringify(settings).includes(SECRET), 'the stored password is sent back to the settings page');
    assert.match(String(settings[2].placeholder), /enregistré/);
});

test('E10 settings: the API address is normalized, an invalid one changes nothing', () => {
    const s = store();
    assert.equal(putExtensionSetting(s, 'apiUrl', ' http://192.0.2.1:1984/ '), true);
    assert.equal(s.items.get('apiUrl'), 'http://192.0.2.1:1984');
    assert.throws(() => putExtensionSetting(s, 'apiUrl', 'pas une adresse'), /invalide/);
    assert.equal(s.items.get('apiUrl'), 'http://192.0.2.1:1984');
});

test('E10 settings: an address with credentials is refused, without repeating them, and not stored', () => {
    const s = store();
    let message = '';
    try {
        putExtensionSetting(s, 'apiUrl', `http://essai:${SECRET}@192.0.2.1:1984`);
    } catch (e) {
        message = String((e as Error).message) + String((e as Error).stack);
    }
    assert.ok(message.includes('identifiant'), 'the address must be refused');
    assert.ok(!message.includes(SECRET), 'the secret was found in the error');
    assert.equal(s.items.has('apiUrl'), false);
});

test('E10 settings: the user name is trimmed, a colon refused', () => {
    const s = store();
    assert.equal(putExtensionSetting(s, 'username', ' essai '), true);
    assert.equal(s.items.get('username'), 'essai');
    assert.throws(() => putExtensionSetting(s, 'username', 'a:b'), /« : »/);
    assert.equal(s.items.get('username'), 'essai');
});

test('E10 settings: the password is stored as typed, an empty value keeps it', () => {
    const s = store();
    assert.equal(putExtensionSetting(s, 'password', ` ${SECRET} `), true);
    assert.equal(s.items.get('password'), ` ${SECRET} `);
    assert.equal(putExtensionSetting(s, 'password', ''), false);
    assert.equal(s.items.get('password'), ` ${SECRET} `);
});

test('E10 settings: a saved password can be cleared', () => {
    const s = store({ username: 'essai', password: SECRET });
    assert.ok(extensionSettings(s).some(x => x.key === 'clearPassword' && x.type === 'button'), 'the clear button');
    assert.equal(putExtensionSetting(s, 'clearPassword', null), true);
    assert.equal(connection(s).password, '');
    assert.ok(!extensionSettings(s).some(x => x.key === 'clearPassword'), 'the button stays without a password');
    assert.doesNotMatch(String(extensionSettings(s)[2].placeholder), /enregistré/);
});

// A credential field names its system in its title: on the bench of 08/12, the Scrypted credentials
// were typed into fields titled only « Identifiant » and « Mot de passe ».
test('E10 settings: each credential setting names its system, the go2rtc API, not Scrypted', () => {
    const settings = extensionSettings(store({ username: 'essai', password: SECRET }));
    const title = (key: string) => settings.find(x => x.key === key)?.title;
    assert.equal(title('username'), 'Identifiant de l\'API go2rtc');
    assert.equal(title('password'), 'Mot de passe de l\'API go2rtc');
    assert.equal(title('clearPassword'), 'Effacer le mot de passe de l\'API go2rtc');
    const fresh = extensionSettings(store());
    for (const key of ['username', 'password']) {
        assert.match(String(fresh.find(x => x.key === key)?.description), /pas celui de Scrypted/,
            `${key}: the description does not say it is not the Scrypted one`);
    }
});

test('E10 settings: an unknown key is not handled', () => {
    assert.equal(putExtensionSetting(store(), 'other', 'x'), false);
});

test('E10 settings: the connection read from the store', () => {
    assert.deepEqual(connection(store()), { apiUrl: 'http://127.0.0.1:1984', username: '', password: '' });
    assert.deepEqual(connection(store({ apiUrl: 'http://192.0.2.1:1984', username: 'essai', password: SECRET })),
        { apiUrl: 'http://192.0.2.1:1984', username: 'essai', password: SECRET });
});

test('E10 settings: the camera setting is the go2rtc stream name', () => {
    const s = store();
    const [setting] = cameraSettings(s);
    assert.equal(setting.key, STREAM_KEY);
    assert.equal(setting.value, '');
    assert.equal(putCameraSetting(s, STREAM_KEY, ' camera_1 '), true);
    assert.equal(cameraStream(s), 'camera_1');
    assert.equal(cameraSettings(s)[0].value, 'camera_1');
});

test('E10 settings: the other camera settings go to the camera', () => {
    assert.equal(putCameraSetting(store(), 'rtspUrl', 'x'), false);
});
