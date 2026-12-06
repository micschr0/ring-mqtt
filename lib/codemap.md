# lib/

## Responsibility

Run the Ring-to-MQTT bridge: load configuration and private state, authenticate to Ring, discover devices, coordinate MQTT and Home Assistant publishing, and manage the sign-in web UI and ringstream process.

## Design

- [main.js](main.js) starts the service. Most modules export singleton instances and coordinate through `utils.event`, the shared `EventEmitter` in [utils.js](utils.js).
- [config.js](config.js) exposes `config.ready`, loads run-mode-specific JSON, resolves add-on MQTT discovery settings, and separates URL credentials from the broker URL. [mqtt-options.js](mqtt-options.js) validates advanced options and TLS settings. [state.js](state.js) stores the system ID, Ring refresh token, and per-device state using serialized atomic writes; device writes are batched.
- [ring.js](ring.js) owns the live Ring SDK client, locations, and device adapters. It verifies the Ring profile before accepting a login, persists token rotation, and reauthenticates only the same account without replacing the client used by existing adapters.
- [mqtt.js](mqtt.js) bridges the event bus to the configured MQTT broker. [web-service.js](web-service.js) serves the sign-in page from [web-template.js](web-template.js), keeps short-lived 2FA attempts in memory, and restricts add-on requests to authenticated Home Assistant ingress admins.

## Flow

1. `main.js` waits for configuration and loads state. With a saved token it waits for network access and tries Ring; missing or failed authentication makes the sign-in UI available (the add-on always starts it). The UI hands a generated token back to `ring.init`.
2. `ring_api_state: connected` starts the MQTT client and closes the web UI outside add-on mode. On `mqtt_state: connected`, `ring.js` discovers devices on initial connection or republishes known locations on reconnect. A Home Assistant `online` status also triggers republishing.
3. `ring.js` maps Ring devices to adapters, tracks location WebSocket availability for hub-backed devices, and starts ringstream if discovery found cameras. Device adapters publish discovery, state, and availability via the event bus; `mqtt.js` routes incoming commands back as topic-named events.
4. [process-handlers.js](process-handlers.js) handles shutdown signals by stopping ringstream and marking online devices offline before exit.

## Integration

- The root [ring-mqtt.js](../ring-mqtt.js) imports the runtime entry point. The separate [init-ring-mqtt.js](../init-ring-mqtt.js) CLI can bootstrap the config and Ring token files.
- [devices/](../devices/codemap.md) implements device-specific MQTT entities, commands, and availability.
- [streamer.js](streamer.js) starts and supervises [ringstream](../ringstream/README.md). Only the Node process owns the Ring client; tickets and signed recording URLs cross the loopback control socket on demand. The helper receives its RTSP reader credentials and `PATH`; FFmpeg receives only `PATH`.
- [ring-client/](ring-client/) is the bundled v6 Ring client for authentication, device discovery and updates.
