---
type: system
title: Device Adapters and Home Assistant Entities
description: How Ring device adapters define Home Assistant MQTT entities, publish discovery, translate state and commands, and model polled, hub-backed, child, and location-mode devices.
tags: [devices, home-assistant, mqtt, adapters, discovery]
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
  - id: openwiki-source-7f4809508232f2ca405c45e8
    resource: repo://devices/lock.js
  - id: openwiki-source-c8741ec8c0c7bead04f06be4
    resource: repo://devices/modes-panel.js
  - id: openwiki-source-0f7d826d0dcfaf47b2d84afb
    resource: repo://devices/thermostat.js
  - id: openwiki-source-a94ae4ea912c0e93c0f8f07d
    resource: repo://lib/ring.js
  - id: openwiki-source-300433733c84e3188776212a
    resource: repo://test/mqtt-device-state.test.js
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# Device Adapters and Home Assistant Entities

The `devices/` package turns Ring account objects into MQTT/Home Assistant entities. `lib/ring.js` selects a concrete adapter for each Ring device and passes the device object plus relationships (`parentDevice`, `childDevices`, security-panel context, event history) into its constructor. Adapters own their entity definitions and translate both directions between MQTT and the Ring SDK.

## Base adapter and entity model

`RingDevice` (`devices/base-ring-device.js`) is the common base. It derives `deviceId` and `locationId` differently for socket versus polled Ring objects, builds the device topic `${ring_topic}/${locationId}/${category}/${deviceId}` and availability topic `<deviceTopic>/status`, and tracks whether discovery has been published. State publications to missing/undefined topics are dropped because entity topics are only generated during discovery.

`publishDiscovery()` iterates `this.entity` and publishes a non-retained Home Assistant discovery message to `homeassistant/<component>/<locationId>/<deviceId>_<entityKey>/config`. It derives names, unique IDs, state topics (including camera `image` and climate `mode_state_topic` variants), command topics for controllable components, metadata such as device class/unit/template/category/attributes, and the shared availability topic. On first publication it records the generated topic properties on the entity, subscribes to every command topic through `utils.event`, and routes received payloads to `processCommand()`. On every publication it compares the resulting topic set with topics persisted by `lib/state.js` and clears stale discovery/state topics for entities that disappeared.

```mermaid
flowchart LR
  R[Ring device onData] -->|state update| A[Adapter publishState]
  A --> M[mqttPublish]
  M --> E[utils.event mqtt_publish]
  E --> B[(MQTT broker)]
  D[publishDiscovery] -->|config + command subscriptions| E
  B -->|command topic| E
  E --> P[Adapter processCommand]
  P --> S[Ring SDK / setInfo / sendCommand]
```

### Disarm-code handling

Alarm control panels are special: when `disarm_code` is configured, discovery uses Home Assistant `REMOTE_CODE` (numeric code) or `REMOTE_CODE_TEXT` (text), sets `code_disarm_required: true`, and installs a `command_template` that wraps only `DISARM` in JSON with the code. The adapter accepts plain `ARM_HOME`/`ARM_AWAY` commands, but for any other payload requires parsed JSON with `action: "DISARM"` and an exact code match; it then forwards the normalized string `DISARM`. The focused test verifies retained discovery is replaced, the code never appears in retained config or logs, invalid JSON/wrong codes are rejected, and unconfigured panels stay unprotected (`test/mqtt-device-state.test.js`).

## Adapter categories

### Polled devices

`RingPolledDevice` (`devices/base-polled-device.js`) is the base for HTTP-polled Ring objects such as `Camera`, `Chime`, `Intercom`, and `ModesPanel`. It sets Home Assistant device metadata from `device.name`/`model` and subscribes to `device.onData` to reset a heartbeat counter and publish state only after discovery and while online. Its 20-second heartbeat monitor takes the device offline when three intervals pass without data and brings it back online shortly after data resumes. `publish()` awaits discovery, waits two seconds for Home Assistant to process it, brings the device online, then publishes state. Helpers wrap health and event-history REST calls so optional failures are logged rather than blocking publication.

### Hub-backed socket devices

`RingSocketDevice` (`devices/base-socket-device.js`) covers alarm and smart-lighting devices that communicate through a location hub. It derives device registry manufacturer/model data from the Ring object, subscribes to `device.onData` and publishes state only while online, and refuses to publish discovery unless the caller reports the location hub connection as connected. Its `initAttributeEntities()` always adds a diagnostic `info` sensor (using the adapter's `primaryAttribute` or `commStatus`) and conditionally adds battery, tamper, and WLAN signal diagnostic entities based on fields present in `device.data`. `publishAttributes()` builds a JSON attribute snapshot for the `info` state topic and feeds attribute-backed entities.

Representative adapters include `Lock` (lock entity plus `lock.command` handler that sends `lock.lock`/`lock.unlock` and optimistically publishes `LOCKING`/`UNLOCKING`), `Switch`, `Siren`, `Valve`, `Keypad`, `SecurityPanel`, `BinarySensor`, `Beam`, `BaseStation`, `RangeExtender`, and attribute-only `Bridge` (its `publishState()` just calls `publishAttributes()`).

### Special composition

- **Child devices:** `getDevice()` computes `childDevices` by matching `data.parentZid` and `parentDevice` from `data.parentZid`. `Thermostat` locates its `thermostat-operating-status` and temperature-sensor children and subscribes to their data streams to publish operating mode, current temperature, and attributes; a standalone temperature sensor child of a thermostat is ignored during discovery. `SmokeCoListener` and similar adapters also consume related devices passed in `deviceInfo`.
- **Location modes:** When `enable_modes` is set and the location supports mode switching, `ring.js` injects a synthetic `location.mode` device. `ModesPanel` is a polled adapter on category `alarm` with a single main `alarm_control_panel` entity (`mode`). It maps Ring location modes (`disarmed`, `home`, `away`) to MQTT alarm states (`disarmed`, `armed_home`, `armed_away`), and handles `mode/command` by retrying `setLocationMode()` up to six times with a 10-second delay while confirming the resulting mode.
- **Security panel context:** For alarm sensors, `getDevice()` attaches the location's security panel; for supported burglar-alarm panels it attaches the list of bypass-capable sensors. This context feeds adapter-specific attributes and commands.

## Commands, state, and persistence

Adapters implement `publishState(data)` and `processCommand(command, message)` with adapter-specific names. The base discovery listener strips the device topic prefix and passes the remaining entity path (for example `lock/command`, `mode/command`, `thermostat/mode_command`) to `processCommand`. Command handlers validate payloads locally and either call Ring SDK methods (`sendCommand`, `setInfo`, location mode calls) or update adapter state. For example, `Thermostat` exposes mode, setpoint, auto low/high, fan mode, and preset commands, validates temperature range and active mode, coalesces paired auto setpoint updates behind a short debounce, and publishes resulting state topics.

Adapters obtain per-device saved settings through `getSavedState()`/`setSavedState()` and rely on `utils.event` for `mqtt_publish` and `mqtt_subscribe`. Discovery topic inventories are stored by device ID in state; `cleanupInactiveDeviceTopics()` removes topics for devices that are active in neither discovery nor the current filtered device list while preserving saved settings for devices that may simply be inactive or filtered out (covered by `test/mqtt-device-state.test.js`).

## Extension seams

Adding a device type means implementing an adapter (typically subclassing `RingSocketDevice` or `RingPolledDevice`), defining `this.entity` entries and `deviceData`, and handling `publishState()`/`processCommand()`. `RingMqtt.getDevice()` (`lib/ring.js`) is the single mapping point from Ring types/classes to adapters, returning `"ignore"` or `"not-supported"` for excluded or unknown types. New dynamic attributes or child relationships flow through the existing `childDevices`/`parentDevice` and `publishAttributeEntities()` mechanisms rather than requiring changes to discovery serialization.
