import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authorization, DEFAULT_API_URL, doorbellUrl, motionUrl, normalizeApiUrl, validateUsername } from '../src/config.ts';

// A secret typed by mistake in the address field: it must never come back in an error.
const SECRET = 'SECRET-URL-4b2d9e';

// Everything an error carries: message, stack, and own properties such as `input` (TypeError of new URL).
function errorText(fn: () => unknown): string {
    try {
        fn();
    } catch (e) {
        return JSON.stringify(e, Object.getOwnPropertyNames(e as object)) + String((e as Error)?.stack);
    }
    assert.fail('no error thrown');
}

test('config: the default API address', () => {
    assert.equal(DEFAULT_API_URL, 'http://127.0.0.1:1984');
    assert.equal(normalizeApiUrl(''), DEFAULT_API_URL);
    assert.equal(normalizeApiUrl('   '), DEFAULT_API_URL);
    assert.equal(normalizeApiUrl(undefined), DEFAULT_API_URL);
});

test('config: the address is trimmed and loses its trailing slashes', () => {
    assert.equal(normalizeApiUrl('  http://127.0.0.1:1984/  '), 'http://127.0.0.1:1984');
    assert.equal(normalizeApiUrl('https://nvr.example/go2rtc//'), 'https://nvr.example/go2rtc');
});

test('config: the witness, a native URL error copies its input', () => {
    // proves that errorText would see a secret carried by an error
    assert.ok(errorText(() => new URL(`pas une adresse ${SECRET}`)).includes(SECRET), 'the witness must find the planted value');
});

test('config: credentials in the address are refused without repeating them', () => {
    const text = errorText(() => normalizeApiUrl(`http://essai-utilisateur:${SECRET}@127.0.0.1:1984`));
    assert.ok(text.includes('identifiant'), 'the error names the rule');
    assert.ok(!text.includes(SECRET), 'the secret was found in the error');
    assert.ok(!text.includes('essai-utilisateur'), 'the user name was found in the error');
});

test('config: the credentials error names the two fields of the go2rtc API by their titles', () => {
    const text = errorText(() => normalizeApiUrl(`http://essai-utilisateur:${SECRET}@127.0.0.1:1984`));
    assert.ok(text.includes('« Identifiant de l\'API go2rtc »'), 'the user name field is not named by its title');
    assert.ok(text.includes('« Mot de passe de l\'API go2rtc »'), 'the password field is not named by its title');
});

test('config: an invalid address is refused without repeating it', () => {
    const text = errorText(() => normalizeApiUrl(`pas une adresse ${SECRET}`));
    assert.ok(text.includes('invalide'), 'the error names the rule');
    assert.ok(!text.includes(SECRET), 'the typed value was found in the error');
});

test('config: only http and https, without query or fragment', () => {
    assert.throws(() => normalizeApiUrl('ftp://127.0.0.1:1984'), /http ou https/);
    assert.throws(() => normalizeApiUrl('http://127.0.0.1:1984/?src=x'), /sans paramètres/);
    assert.throws(() => normalizeApiUrl('http://127.0.0.1:1984/#x'), /sans paramètres/);
});

test('config: the motion URL of a stream', () => {
    assert.equal(motionUrl('http://127.0.0.1:1984', 'camera_1').href, 'http://127.0.0.1:1984/api/homekit/motion?src=camera_1');
    assert.equal(motionUrl('https://nvr.example/go2rtc', 'camera_1').href, 'https://nvr.example/go2rtc/api/homekit/motion?src=camera_1');
});

test('config: the stream name is encoded in the query', () => {
    const url = motionUrl('http://127.0.0.1:1984', 'a b&c#d');
    assert.equal(url.pathname, '/api/homekit/motion');
    assert.equal(url.searchParams.get('src'), 'a b&c#d');
    assert.equal(url.hash, '');
});

test('config: Basic authorization header', () => {
    assert.equal(authorization('essai', 'mdp'), `Basic ${Buffer.from('essai:mdp').toString('base64')}`);
    assert.equal(authorization('', 'mdp'), `Basic ${Buffer.from(':mdp').toString('base64')}`);
    assert.equal(authorization('été', 'clé'), `Basic ${Buffer.from('été:clé', 'utf8').toString('base64')}`);
    assert.equal(authorization('', ''), undefined);
});

test('config: a user name with a colon cannot travel in Basic', () => {
    assert.throws(() => validateUsername('a:b'), /« : »/);
    assert.throws(() => validateUsername('a:b'), /« Identifiant de l'API go2rtc »/, 'the message names the setting');
    assert.doesNotThrow(() => validateUsername('essai'));
    assert.doesNotThrow(() => validateUsername(''));
});

test('doorbellUrl: the doorbell API of the stream, the path prefix kept', () => {
    assert.equal(doorbellUrl('http://127.0.0.1:1984', 'sonnette_1').href, 'http://127.0.0.1:1984/api/homekit/doorbell?src=sonnette_1');
    assert.equal(doorbellUrl('https://nvr.example/go2rtc/', 'a b').href, 'https://nvr.example/go2rtc/api/homekit/doorbell?src=a+b');
});
