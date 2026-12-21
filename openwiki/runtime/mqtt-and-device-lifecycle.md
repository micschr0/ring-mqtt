---
type: workflow
title: MQTT Bridge and Device Lifecycle
description: How the shared event bus connects Ring discovery, MQTT client lifecycle, Home Assistant status, device publishing/availability, command routing, stale-topic cleanup, and shutdown.
tags: [mqtt, event-bus, discovery, lifecycle, availability, commands]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T07:47:39.358Z
sources:
  - id: openwiki-source-f4287750e5c4bf43c5847473
    resource: repo://devices/base-polled-device.js
  - id: openwiki-source-6505896f9a863117302411a2
    resource: repo://devices/base-ring-device.js
  - id: openwiki-source-55d973e1aff70afc70642465
    resource: repo://devices/base-socket-device.js
  - id: openwiki-source-a33b1246b364ba14a2702e1c
    resource: repo://lib/mqtt.js
  - id: openwiki-source-fbe5acad5bb71c91a5eafb55
    resource: repo://lib/process-handlers.js
  - id: openwiki-source-a94ae4ea912c0e93c0f8f07d
    resource: repo://lib/ring.js
  - id: openwiki-source-7e6abb6577c4cd283206381b
    resource: repo://lib/utils.js
  - id: openwiki-source-300433733c84e3188776212a
    resource: repo://test/mqtt-device-state.test.js
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# MQTT Bridge and Device Lifecycle

Most runtime modules are singletons coordinating through `utils.event`, a shared Node `EventEmitter` (`lib/utils.js`). `lib/ring.js` owns Ring discovery and device adapters, `lib/mqtt.js` bridges the bus to the broker, `lib/state.js` persists device settings and discovery-topic inventories, and `lib/process-handlers.js` coordinates shutdown.

```mermaid
flowchart TD
  RA[ring.init succeeds] -->|ring_api_state connected| M[mqtt.init]
  M -->|connect| MC[mqtt_state connected]
  MC --> R[ring.initRingData + cleanupInactiveDeviceTopics + publishLocations]
  R -->|publishDiscovery/publishState| EV[utils.event mqtt_publish]
  EV --> B[(MQTT broker)]
  B -->|non-retained command topic| M2[mqtt.js message handler]
  M2 -->|event topic = last two segments| EV2[utils.event topic listener in device]
  EV2 --> PC[adapter processCommand]
  HA[HA status online] -->|ha_status| R
```

## MQTT client bridge

`mqtt.js` starts a client only after `ring_api_state: connected` is emitted and the client does not already exist, after a two-second delay. The client connects with the configured `mqtt_url` and `brokerOptions`, always overriding to `clean: true` and `resubscribe: true` so a fresh broker session cannot deliver queued commands. Startup also subscribes to `hass_topic`, `hass/status`, and `hassio/status`; connection setup failures log and exit the process.

Event-bus publications and subscriptions are validated before touching the client. `mqtt_publish` publishes with QoS 1 and a default `retain = true` (numeric payloads are converted to strings); `mqtt_subscribe` subscribes to a topic. Invalid/empty topics are logged and ignored so asynchronous device code cannot trigger an unhandled MQTT client exception.

Client callbacks emit lifecycle events:

- `connect` emits `mqtt_state: connected` once until a disconnect/reconnect occurs.
- `reconnect` and `error` mark the client disconnected and emit `mqtt_state: disconnected`.
- `message` emits `ha_status` for the three Home Assistant status topics (payload string); otherwise, for any non-command topic message that is **not retained**, it emits a bus event named by the topic, passing the last two path segments as the command key and the string payload. Retained deliveries are deliberately ignored, as tested by the MQTT startup/reconnect test.

Adapters subscribe command topics during discovery and register listeners on those same topic events; each listener receives the suffix (for example `lock/command` or `mode/command`) plus message/source and forwards to `processCommand()`.

## Discovery and adapter selection

On the first `mqtt_state: connected`, `ring.js` marks MQTT connected, runs `initRingData()`, cleans stale inactive-device topics, then publishes locations. On later MQTT connects it skips rediscovery and republishes existing locations. A `ha_status` message equal to `online` triggers another location publication after a five-second delay to recover from Home Assistant restarts.

`initRingData()` retrieves all Ring locations and, for each, calls `location.getDevices()`. When cameras are enabled, it also collects `location.cameras`, `chimes`, and `intercoms`; camera offline event history is fetched in a separate REST call (failures are logged without blocking discovery). If modes are enabled and the location supports mode switching, a synthetic `location.mode` device is appended. While waiting for hub-backed discovery, a periodic logger reports offline assets without blocking the event loop.

Each device is deduplicated by `deviceId` + `locationId` and otherwise passed to `getDevice()` with child/parent relationships and event history; adapters are tracked in `this.devices`, while `"ignore"` and `"not-supported"` results are logged and skipped. After all locations are processed, if any cameras were discovered, `streamer.init(cameras)` starts or updates the ringstream helper. The same `getDevice()` mapping and adapter/entity details are described in the device adapters page.

## Hub connection gating and publication

Locations with hubs use the Ring location WebSocket connection state rather than only polling:

- On first publication for a hub location, `ring.js` subscribes once to `location.onConnected`. A `true` transition publishes all location devices only if the previous `isConnected` was false.
- A `false` transition waits 30 seconds before declaring the location disconnected; if still disconnected, it marks `isConnected = false` and calls `offline()` on every `RingSocketDevice` in that location.
- Locations without hubs simply publish devices directly.

`publishDevices(location)` returns immediately unless MQTT is connected and calls each adapter's `publish(location.onConnected._value)`. `RingPolledDevice.publish()` runs discovery, waits two seconds, marks online, and publishes state. `RingSocketDevice.publish(locationConnected)` only performs that sequence when the location is connected. Adapters thereafter publish state on Ring `onData` updates when online and after discovery; `RingDevice.mqttPublish` drops state with invalid/undefined topics before discovery. Availability is published retained on `<deviceTopic>/status` as `online`/`offline`; `online()` suppresses delayed online messages when the device is shutting down.

## State ownership and stale topic cleanup

Device adapters own runtime entity state and per-adapter saved settings. Shared persistence is split:

- `state.devices` stores adapter-provided settings (for example snapshot mode, event selector, video mode, notification durations) keyed by device ID, written through debounced saves.
- `state.discoveryTopics` stores the exact discovery/state topics generated for each device.

`RingDevice.publishDiscovery()` compares current topic sets against `state.getDeviceDiscoveryTopics(deviceId)` and publishes an empty non-retained payload for removed entity topics before updating state. On initial account discovery, `ring.cleanupInactiveDeviceTopics()` goes further: for any stored device ID not present in the active discovered device list (devices may be filtered by configuration or temporarily absent), it publishes empty payloads for stored topics and removes the discovery-topic inventory, while preserving saved device settings. Tests verify stale topic clearing and preservation of settings for inactive/reenabled devices.

## Shutdown behavior

`process-handlers.js` registers handlers for process `exit`, `SIGINT`, and `SIGTERM` (exit code 0), plus `uncaughtException` (exit code 2) and `unhandledRejection` (logs a warning, or a concise message for recognized refresh-token/access errors without exiting). `processExit()` sleeps briefly, calls `ring.streamerShutdown()` to stop the helper and control server, marks every currently online device offline with its `shutdown` flag set (preventing late online publishes), waits, and exits.
