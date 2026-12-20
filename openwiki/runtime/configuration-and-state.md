---
type: system
title: Configuration, Private State, and Bootstrap
description: How Ring-MQTT selects and loads configuration per runtime mode, validates and separates MQTT/TLS settings, persists private state with serialized atomic writes, and bootstraps credentials via init-ring-mqtt.
tags: [configuration, state, persistence, mqtt, tls, bootstrap]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T07:47:39.358Z
sources:
  - id: openwiki-source-f39b62ca654df51f6689aa28
    resource: repo://config.json
  - id: openwiki-source-7bfd320dcb0f4c89fe1cd767
    resource: repo://init-ring-mqtt.js
  - id: openwiki-source-f6f99b85088f1716c38ca8bf
    resource: repo://lib/config.js
  - id: openwiki-source-e09d7df945f0383d01fc527f
    resource: repo://lib/mqtt-options.js
  - id: openwiki-source-f316975af531e9cf4e443930
    resource: repo://lib/state.js
  - id: openwiki-source-7506cf169403f6f6261813f9
    resource: repo://test/local-compatibility.test.js
  - id: openwiki-source-65f22d4bce87c00e74b34f32
    resource: repo://test/login-persistence.test.js
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# Configuration, Private State, and Bootstrap

Ring-MQTT separates public runtime configuration from private account/device state. `lib/config.js` resolves run mode, loads the mode-specific config file, applies defaults, and normalizes MQTT settings. `lib/state.js` owns `ring-state.json` (Ring refresh token, system ID, saved per-device settings, and discovery-topic inventory). `init-ring-mqtt.js` is a standalone interactive bootstrap CLI that writes the initial token and optional config.

## Runtime mode and config files

`RUNMODE` defaults to `standard`. Configuration initialization selects the file by mode and exits the process if a required file is missing or cannot be parsed:

| Mode | Config file | State file |
| --- | --- | --- |
| `docker` | `/data/config.json` (must exist) | `/data/ring-state.json` |
| `addon` | `/data/options.json` | `/data/ring-state.json` |
| `standard` (default) | `config.json` beside `lib/`, or `RINGMQTT_CONFIG` basename | `ring-state.json` beside `lib/` |

After loading, `lib/config.js` forces defaults for any unset keys: `ring_topic: "ring"`, `hass_topic: "homeassistant/status"`, `enable_cameras: true`, `enable_modes: false`, `enable_panic: false`, and empty `disarm_code`. The bundled `config.json` shows the full standard schema (`mqtt_url`, `mqtt_options`, `livestream_user`, `livestream_pass`, `disarm_code`, feature switches, topics, and `location_ids`).

In add-on mode, configuration calls `doMqttDiscovery()` before normalizing MQTT: it reads and then deletes `HAMQTTUSER`/`HAMQTTPASS` from `process.env`, resolves `auto_hostname` (using `HAMQTTHOST` or `core-mosquitto`, or `HAHOSTNAME` for `mqtts`), `auto_username`, and `auto_password`, fills default ports (`1883` or `8883` for TLS), and never logs discovered credentials. Add-on startup hooks supply those variables from the Home Assistant MQTT service.

## MQTT URL and option validation

`configureMqtt(discover)` parses `mqtt_url`, extracts any URL username/password, clears them from the URL, and calls `mqttOptions(url.href, mqtt_options)`. If the parsed options do not contain an explicit `auth`, URL credentials are decoded and assigned to `username`/`password`; `mqtt_url` is rewritten without inline credentials and `brokerOptions` holds the final client settings.

`mqttOptions()` accepts only `mqtt:`, `mqtts:`, `ws:`, and `wss:` URLs and a string of comma-separated CLI-style options parsed with minimist. It rejects positional arguments, object values, and a denylist of transport/routing/agent keys (`protocol`, `servers`, `host`, `hostname`, `port`, `path`, `socketPath`, `wsOptions`, `checkServerIdentity`, `lookup`, `agent`). String values `"true"`/`"false"` become booleans. `key`, `cert`, `ca`, and `pfx` must be non-empty file paths and are read synchronously into buffers; unreadable files throw. For TLS URLs (`mqtts:`, `wss:`), certificate verification may not be disabled—`rejectUnauthorized` is forced `true` and a TLS secure context is created; TLS material options are rejected for non-TLS URLs. Focused tests verify verification enforcement and rejection of unreadable TLS files.

## Private state storage

`lib/state.js` initializes the state path by mode and loads the file defensively:

- Opens with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, rejects non-regular files, forces mode `0600`, and parses JSON expecting an object.
- Missing files are treated as first run (generating a random SHA-256 `systemId`); malformed/unreadable existing files throw while preserving the file on disk.
- Generated `systemId` is a SHA-256 hash of 32 random bytes when absent. Legacy top-level `push_credentials` is removed and the state immediately rewritten.
- Missing/invalid `devices` and `discoveryTopics` are replaced with objects.

The state shape is `{ ring_token, systemId, devices, discoveryTopics }`. Consumers can read/set per-device saved settings (`getDeviceSavedState`, `setDeviceSavedState`, `getAllSavedStates`) and discovery-topic inventories (`getDeviceDiscoveryTopics`, `setDeviceDiscoveryTopics`, `getAllDiscoveryTopics`, `removeDeviceDiscoveryTopics`).

### Serialized, atomic writes

All writes go through `saveStateFile(token)` using `write-file-atomic` with mode `0600`. Writes are chained off `pendingWrite` so a snapshot taken for a later write includes earlier completed writes; in particular a queued device-state write cannot revert a newly rotated refresh token on disk. When passed a token, the in-memory `ring_token` is updated only after the atomic write succeeds; failures throw `StateWriteError` ("Ring credentials could not be saved...") so login/reauth flows can surface storage problems instead of reporting false success.

Device and discovery-topic changes call `scheduleSave()`, which collapses bursts into at most one pending save after a one-second delay while a write is already scheduled. Save failures from scheduled writes are logged without crashing the runtime. Discovery-topic updates only schedule a write when the topic list actually differs.

Security and ordering behavior is covered by focused tests: state files are chmodded to `0600` on read and write, 2FA/login reports storage failure until fresh state can read the saved token, a queued device snapshot preserves a new refresh token, and a cold-start retry uses a rotated token after storage recovers.

## Bootstrap CLI

`init-ring-mqtt.js` is a separate entrypoint. It selects `/data` when the container init hook `/etc/cont-init.d/ring-mqtt.sh` exists, otherwise the repository directory, and reads `ring-state.json` if present (malformed JSON exits with guidance). It creates `systemId` when needed, prompts for Ring email/password, obtains an auth token through `RingRestClient`, prompts for a 2FA code if `using2fa`, then verifies the resulting refresh token via `RingApi.getProfile()` requiring a safe-integer profile ID before returning the SDK-normalized token. The state file is written atomically with mode `0600`; a failed save exits non-zero without claiming success.

If `config.json` does not exist next to the chosen data directory, the CLI optionally prompts for an MQTT URL and writes a default config (bundled defaults plus the entered URL, or `mqtt://localhost:1883`) atomically with mode `0600`.
