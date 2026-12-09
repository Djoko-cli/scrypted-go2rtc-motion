import type { Setting, SettingValue } from '@scrypted/sdk';
import type { Connection } from './camera.ts';
import { DEFAULT_API_URL, normalizeApiUrl, PASSWORD_TITLE, USERNAME_TITLE, validateUsername } from './config.ts';

// Settings of the extension (go2rtc API address and credentials) and of each camera (go2rtc stream name).
// The stored password is never sent back to the settings page: its field stays empty, with a placeholder
// saying it is saved, and an empty value keeps it.

export interface Store {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

const GROUP = 'Mouvement go2rtc';
export const STREAM_KEY = 'go2rtcMotion:stream';

export function extensionSettings(store: Store): Setting[] {
    const saved = !!store.getItem('password');
    const settings: Setting[] = [
        {
            key: 'apiUrl',
            title: 'Adresse de l\'API go2rtc',
            description: 'Adresse de l\'API de go2rtc vue depuis Scrypted, sans identifiant.',
            value: store.getItem('apiUrl') || DEFAULT_API_URL,
            placeholder: DEFAULT_API_URL,
        },
        {
            key: 'username',
            title: USERNAME_TITLE,
            description: 'Identifiant de l\'API de go2rtc (api: username dans sa configuration), pas celui de Scrypted.',
            value: store.getItem('username') || '',
        },
        {
            key: 'password',
            title: PASSWORD_TITLE,
            type: 'password',
            description: saved
                ? 'Mot de passe de l\'API go2rtc enregistré. Saisir une nouvelle valeur pour le remplacer.'
                : 'Mot de passe de l\'API de go2rtc (api: password), pas celui de Scrypted. '
                    + 'Il part seulement dans l\'en-tête Authorization.',
            value: '',
            placeholder: saved ? 'enregistré' : '',
        },
    ];
    if (saved) {
        settings.push({
            key: 'clearPassword',
            title: 'Effacer le mot de passe de l\'API go2rtc',
            type: 'button',
            description: 'Efface le mot de passe de l\'API go2rtc enregistré (une valeur vide dans le champ le garde).',
        });
    }
    return settings;
}

// true when a connection setting changed: the cameras reopen their stream
export function putExtensionSetting(store: Store, key: string, value: SettingValue): boolean {
    const text = String(value ?? '');
    if (key === 'apiUrl') {
        store.setItem('apiUrl', normalizeApiUrl(text));
        return true;
    }
    if (key === 'username') {
        const username = text.trim();
        validateUsername(username);
        store.setItem('username', username);
        return true;
    }
    if (key === 'clearPassword') {
        store.setItem('password', '');
        return true;
    }
    if (key === 'password') {
        if (!text) return false;
        store.setItem('password', text);
        return true;
    }
    return false;
}

export function connection(store: Store): Connection {
    return {
        apiUrl: store.getItem('apiUrl') || DEFAULT_API_URL,
        username: store.getItem('username') || '',
        password: store.getItem('password') || '',
    };
}

export function cameraSettings(store: Store): Setting[] {
    return [{
        key: STREAM_KEY,
        group: GROUP,
        title: 'Flux go2rtc',
        description: 'Nom du flux dans go2rtc dont la source homekit:// porte #motion=1 (ex. camera_1). '
            + 'Le mouvement détecté par la caméra elle-même arrive par GET /api/homekit/motion.',
        value: cameraStream(store),
        placeholder: 'camera_1',
    }];
}

// true when the key is the stream name; the other keys go to the camera
export function putCameraSetting(store: Store, key: string, value: SettingValue): boolean {
    if (key !== STREAM_KEY) return false;
    store.setItem('stream', String(value ?? '').trim());
    return true;
}

export function cameraStream(store: Store): string {
    return store.getItem('stream') || '';
}
