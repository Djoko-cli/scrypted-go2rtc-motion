# go2rtc Motion for Scrypted

[English](#english) · [Français](#français)

## English

A Scrypted plugin that adds a motion sensor (`MotionSensor`) to cameras whose own motion detection reaches Scrypted through go2rtc. go2rtc keeps the HomeKit session of the camera, subscribes to its Motion Detected characteristic (`#motion=1` on the `homekit://` source) and publishes the state on its API; this plugin follows that state. Scrypted's HomeKit plugin then starts HomeKit Secure Video recordings on the camera's own detection, instead of an image analysis such as OpenCV.

It needs a go2rtc build with the motion API (`GET /api/homekit/motion?src=<stream>`), which upstream go2rtc does not have.

### How it works

```
camera ─HAP events─▶ go2rtc (homekit://…#motion=1) ─server-sent events─▶ this plugin ─MotionSensor─▶ Scrypted ─HomeKit plugin─▶ Home app (HKSV)
```

- One event stream per camera: `event: motion` with `data: {"motion":true}`, `false` or `null` (unknown), and a `: ping` comment every 15 s.
- `motionDetected` follows the camera. It goes to false on `null`, as soon as the connection drops, and after 45 s without any data.
- go2rtc knows the motion state only while a consumer holds the camera stream (Scrypted's prebuffer for HKSV, for example). Otherwise the state stays unknown (`null`), the motion stays false, and the camera console says so once.
- The connection reopens with a growing wait (1 s, doubled up to 60 s). A 404 (the stream has no `homekit://` source with `#motion=1`, or no such stream) is logged once with the reason given by go2rtc, then retried every minute. A 401 is logged, without the credentials.
- The credentials travel only in the `Authorization: Basic` header: never in a URL, a log line or an error message. The stored password is never sent back to the settings page.

### Requirements

- **go2rtc with the HomeKit motion API.** This plugin reads `GET /api/homekit/motion?src=<stream>`, served for a `homekit://` source that carries `#motion=1`. Upstream go2rtc does not have it yet: build go2rtc from the [`motion/homekit-events`](https://github.com/Djoko-cli/go2rtc/tree/motion/homekit-events) branch of the Djoko-cli/go2rtc fork. That branch is go2rtc 1.9.14 with the HomeKit two-way audio pull requests ([#2550](https://github.com/AlexxIT/go2rtc/pull/2550), [#2551](https://github.com/AlexxIT/go2rtc/pull/2551)), the motion and doorbell subscriptions (`#motion=1`, `#doorbell=1`), and a keep-alive for idle HomeKit connections (`#keepalive=<seconds>`).
- **A HomeKit camera paired with go2rtc** (a `homekit://` source), whose stream a consumer holds, such as Scrypted's prebuffer for HKSV: go2rtc knows the motion state only while the camera session is open.
- **Scrypted** and its HomeKit plugin, for HomeKit Secure Video.

### Setup

1. Build and deploy: `npm install`, `npm run build`, `npx scrypted login <host>`, then `npm run scrypted-deploy <host>`.
2. In the plugin settings, set the go2rtc API address as Scrypted sees it (default `http://127.0.0.1:1984`), then the user name and the password of the go2rtc API, in **Identifiant de l'API go2rtc** and **Mot de passe de l'API go2rtc**: the `api` credentials of go2rtc, not those of Scrypted. **Effacer le mot de passe de l'API go2rtc** clears a saved password.
3. Open the camera, go to **Extensions** and enable **go2rtc Motion**. In the camera settings, under **Mouvement go2rtc**, set the go2rtc stream name, for example `camera_1`.
4. Disable the other motion detection of the camera (OpenCV for example), then restart the HomeKit plugin.
5. After each deployment, check the extensions of the cameras: a deployment once disabled another extension.

### Another motion detection on the same camera

Scrypted passes `canMixin` the interfaces of the camera and of the extensions placed before this one, and removes an extension from the camera when its `canMixin` refuses it. So this plugin is offered even when another extension already gives `MotionSensor`.

When both are enabled, the camera publishes the `motionDetected` of the outermost one, the last enabled:

- go2rtc Motion enabled after the other: it says so at once in the camera console, and its motion is the one that counts;
- the other enabled after go2rtc Motion: every 30 s, go2rtc Motion compares the published motion with its own and rewrites its value when they differ; if they still differ at the next check, it says once that another extension holds the motion.

The rewrite also clears a value left by a detection that was just disabled: Scrypted keeps an extension as it is when an extension placed after it is removed. Disable the other detection anyway: it still analyzes the image. And disable go2rtc Motion outside a motion: once removed, it cannot clear its last value, which stays until another detection changes it.

### Doorbell

On a camera of type **Doorbell**, the plugin also adds the doorbell button, as a `BinarySensor`: Scrypted's HomeKit plugin publishes such a camera in the Home app as a doorbell (press notification with an image, chime on the HomePods), with HomeKit Secure Video.

- go2rtc subscribes to the button on the same HomeKit session (`#doorbell=1` on the `homekit://` source, beside `#motion=1`) and serves `GET /api/homekit/doorbell?src=<stream>`: `event: state` (`subscribed` or `unknown`) first, then one `event: press` per press.
- Each press sets `binaryState` to true, then back to false after about 1 s. The HomeKit plugin rings for each event it sees while `binaryState` is true, so true is never written over true: a press during the pulse writes false, then true after about 100 ms, and close presses each ring once, in turn.
- A cut of the connection sets `binaryState` to false and forgets the presses still waiting: a press is never replayed when the connection comes back. go2rtc's state `unknown` (no button, subscription refused, or no consumer on the stream) is said once in the camera console.
- Set the type once in Scrypted, on the camera, then enable the plugin: Scrypted builds the extension again when the type changes. Restart the HomeKit plugin afterwards.

### Tests

```bash
npm test
```

An end-to-end test runs against a go2rtc build with the motion API when `GO2RTC_BIN` is set. `npm run build` runs `tsc` first: the bundler alone builds despite a type error.

### Leak guard

This repository may become public. Its commits and pushes go through a local leak guard, installed in `.git/hooks`, that refuses real identifiers (addresses, names, device identifiers). In tests and examples, use only made-up values: `192.0.2.x`, `camera_1`. Never bypass the guard with `--no-verify`.

## Français

Une extension Scrypted qui ajoute un capteur de mouvement (`MotionSensor`) aux caméras dont la détection de mouvement embarquée arrive à Scrypted par go2rtc. go2rtc garde la session HomeKit de la caméra, s'abonne à sa caractéristique Motion Detected (`#motion=1` sur la source `homekit://`) et publie l'état sur son API ; cette extension suit cet état. Le plugin HomeKit de Scrypted déclenche alors les enregistrements HomeKit Secure Video sur la détection de la caméra elle-même, au lieu d'une analyse d'image comme OpenCV.

Elle demande une version de go2rtc qui porte l'API de mouvement (`GET /api/homekit/motion?src=<flux>`), absente de go2rtc d'origine.

### Fonctionnement

```
caméra ─événements HAP─▶ go2rtc (homekit://…#motion=1) ─événements serveur─▶ cette extension ─MotionSensor─▶ Scrypted ─plugin HomeKit─▶ Maison (HKSV)
```

- Un flux d'événements par caméra : `event: motion` avec `data: {"motion":true}`, `false` ou `null` (inconnu), et un commentaire `: ping` toutes les 15 s.
- `motionDetected` suit la caméra. Il passe à faux sur `null`, dès que la connexion tombe, et après 45 s sans aucune donnée.
- go2rtc ne connaît l'état du mouvement que tant qu'un consommateur tient le flux de la caméra (le prébuffer de Scrypted pour HKSV, par exemple). Sinon l'état reste inconnu (`null`), le mouvement reste à faux, et la console de la caméra le dit une fois.
- La connexion se rouvre avec une attente croissante (1 s, doublée jusqu'à 60 s). Un 404 (le flux n'a pas de source `homekit://` avec `#motion=1`, ou n'existe pas) se journalise une fois avec la raison donnée par go2rtc, puis se réessaie toutes les minutes. Un 401 se journalise, sans les identifiants.
- Les identifiants partent seulement dans l'en-tête `Authorization: Basic` : jamais dans une URL, une ligne de journal ou un message d'erreur. Le mot de passe enregistré ne revient jamais à la page des réglages.

### Prérequis

- **go2rtc avec l'API de mouvement HomeKit.** Cette extension lit `GET /api/homekit/motion?src=<flux>`, servie pour une source `homekit://` qui porte `#motion=1`. go2rtc d'origine ne l'a pas encore : construire go2rtc depuis la branche [`motion/homekit-events`](https://github.com/Djoko-cli/go2rtc/tree/motion/homekit-events) du fork Djoko-cli/go2rtc. Cette branche est go2rtc 1.9.14 avec les pull requests de l'audio bidirectionnel HomeKit ([#2550](https://github.com/AlexxIT/go2rtc/pull/2550), [#2551](https://github.com/AlexxIT/go2rtc/pull/2551)), les abonnements au mouvement et à la sonnette (`#motion=1`, `#doorbell=1`) et un signe de vie pour les connexions HomeKit inactives (`#keepalive=<secondes>`).
- **Une caméra HomeKit appairée à go2rtc** (source `homekit://`), dont un consommateur tient le flux, comme le prébuffer de Scrypted pour HKSV : go2rtc ne connaît l'état du mouvement que tant que la session de la caméra est ouverte.
- **Scrypted** et son plugin HomeKit, pour HomeKit Secure Video.

### Installation

1. Construire et déployer : `npm install`, `npm run build`, `npx scrypted login <hôte>`, puis `npm run scrypted-deploy <hôte>`.
2. Dans les réglages de l'extension, renseigner l'adresse de l'API de go2rtc vue depuis Scrypted (par défaut `http://127.0.0.1:1984`), puis l'identifiant et le mot de passe de l'API de go2rtc, dans **Identifiant de l'API go2rtc** et **Mot de passe de l'API go2rtc** : les identifiants `api` de go2rtc, pas ceux de Scrypted. **Effacer le mot de passe de l'API go2rtc** efface un mot de passe enregistré.
3. Ouvrir la caméra, aller dans **Extensions** et activer **go2rtc Motion**. Dans les réglages de la caméra, sous **Mouvement go2rtc**, renseigner le nom du flux go2rtc, par exemple `camera_1`.
4. Couper l'autre détection de mouvement de la caméra (OpenCV par exemple), puis redémarrer le plugin HomeKit.
5. Après chaque déploiement, revérifier les extensions des caméras : un déploiement a déjà désactivé une autre extension.

### Une autre détection de mouvement sur la même caméra

Scrypted passe à `canMixin` les interfaces de la caméra et des extensions placées avant celle-ci, et retire une extension de la caméra quand son `canMixin` la refuse. Cette extension se propose donc même quand une autre donne déjà `MotionSensor`.

Quand les deux sont actives, la caméra publie le `motionDetected` de la plus extérieure, la dernière activée :

- go2rtc Motion activée après l'autre : elle le dit aussitôt dans la console de la caméra, et c'est son mouvement qui compte ;
- l'autre activée après go2rtc Motion : toutes les 30 s, go2rtc Motion compare le mouvement publié au sien et réécrit sa valeur s'ils diffèrent ; s'ils diffèrent encore au contrôle suivant, elle dit une fois qu'une autre extension tient le mouvement.

La réécriture efface aussi une valeur laissée par une détection qu'on vient de couper : Scrypted garde une extension telle quelle quand on retire une extension placée après elle. Couper l'autre détection quand même : elle analyse toujours l'image. Et couper go2rtc Motion hors mouvement : une fois retirée, elle ne peut plus effacer sa dernière valeur, qui reste jusqu'à ce qu'une autre détection la change.

### Sonnette

Sur une caméra de type **Doorbell**, l'extension ajoute aussi le bouton de la sonnette, en `BinarySensor` : le plugin HomeKit de Scrypted publie une telle caméra dans Maison comme une sonnette (notification d'appui avec image, carillon des HomePod), avec HomeKit Secure Video.

- go2rtc s'abonne au bouton sur la même session HomeKit (`#doorbell=1` sur la source `homekit://`, à côté de `#motion=1`) et sert `GET /api/homekit/doorbell?src=<flux>` : `event: state` (`subscribed` ou `unknown`) d'abord, puis un `event: press` par appui.
- Chaque appui met `binaryState` à vrai, puis le remet à faux au bout d'environ 1 s. Le plugin HomeKit sonne à chaque événement vu pendant que `binaryState` est vrai : vrai ne s'écrit donc jamais sur vrai. Un appui pendant l'impulsion écrit faux, puis vrai environ 100 ms plus tard, et des appuis rapprochés sonnent chacun une fois, à leur tour.
- Une coupure de la connexion remet `binaryState` à faux et oublie les appuis encore en attente : un appui ne se rejoue jamais au retour de la connexion. L'état `unknown` de go2rtc (pas de bouton, abonnement refusé, ou aucun consommateur sur le flux) se dit une fois dans la console de la caméra.
- Régler une fois le type dans Scrypted, sur la caméra, puis activer l'extension : Scrypted reconstruit l'extension quand le type change. Redémarrer ensuite le plugin HomeKit.

### Tests

```bash
npm test
```

Un essai de bout en bout tourne contre une version de go2rtc qui porte l'API de mouvement quand `GO2RTC_BIN` est défini. `npm run build` lance d'abord `tsc` : l'empaqueteur seul construit malgré une erreur de type.

### Garde anti-fuite

Ce dépôt peut devenir public. Ses commits et ses envois passent par un garde anti-fuite local, installé dans `.git/hooks`, qui refuse les identifiants réels (adresses, noms, identifiants d'appareils). Dans les tests et les exemples, seulement des valeurs inventées : `192.0.2.x`, `camera_1`. Ne jamais contourner le garde avec `--no-verify`.
