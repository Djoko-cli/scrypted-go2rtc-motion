// Settings of the go2rtc API. The credentials travel only in the Authorization header: never in the URL,
// a log line or an error message. So the errors below never repeat the value they refuse: an address
// typed with user:password@ would carry the password into the error.

export const DEFAULT_API_URL = 'http://127.0.0.1:1984';

// The titles of the credential fields name their system, the go2rtc API: on the bench of 08/12, the
// Scrypted credentials were typed into fields titled only « Identifiant » and « Mot de passe ».
// The messages that send the user to these fields quote them by these titles.
export const USERNAME_TITLE = 'Identifiant de l\'API go2rtc';
export const PASSWORD_TITLE = 'Mot de passe de l\'API go2rtc';

export function normalizeApiUrl(value: unknown): string {
    const text = String(value ?? '').trim();
    if (!text) return DEFAULT_API_URL;

    let url: URL;
    try {
        url = new URL(text);
    } catch {
        // the TypeError of new URL copies the input in its `input` property: not rethrown
        throw new Error('Adresse de l\'API go2rtc invalide : attendu http://hôte:port');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new Error('Adresse de l\'API go2rtc : http ou https seulement');
    if (url.username || url.password)
        throw new Error(`Adresse de l'API go2rtc : pas d'identifiant dans l'adresse, utiliser les champs « ${USERNAME_TITLE} » et « ${PASSWORD_TITLE} »`);
    if (url.search || url.hash)
        throw new Error('Adresse de l\'API go2rtc : sans paramètres (? ou #)');
    return url.origin + url.pathname.replace(/\/+$/, '');
}

// GET <api>/api/homekit/<api>?src=<stream>, the path prefix of the address kept (reverse proxy)
export function eventsUrl(apiUrl: string, api: 'motion' | 'doorbell', stream: string): URL {
    const url = new URL(`api/homekit/${api}`, apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`);
    url.searchParams.set('src', stream);
    return url;
}

export function motionUrl(apiUrl: string, stream: string): URL {
    return eventsUrl(apiUrl, 'motion', stream);
}

export function doorbellUrl(apiUrl: string, stream: string): URL {
    return eventsUrl(apiUrl, 'doorbell', stream);
}

export function authorization(username: string, password: string): string | undefined {
    if (!username && !password) return undefined;
    return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

// Basic splits the user name from the password at the first colon (RFC 7617)
export function validateUsername(username: string): void {
    if (username.includes(':')) throw new Error(`« ${USERNAME_TITLE} » ne peut pas contenir « : »`);
}
