---
type: overview
title: Ring-MQTT Quickstart
description: Orientation to the Ring-MQTT 6 fork preview, its main runtime components and entry points, the end-to-end startup and media data flows, and where to read next for each system.
tags: [quickstart, architecture, navigation, ring-mqtt]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T07:47:39.358Z
sources:
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-4910f6cf518b377627c84805
    resource: repo://codemap.md
  - id: openwiki-source-429570d6d310c4363c1b9ae1
    resource: repo://lib/main.js
  - id: openwiki-source-a33b1246b364ba14a2702e1c
    resource: repo://lib/mqtt.js
  - id: openwiki-source-fbe5acad5bb71c91a5eafb55
    resource: repo://lib/process-handlers.js
  - id: openwiki-source-a94ae4ea912c0e93c0f8f07d
    resource: repo://lib/ring.js
  - id: openwiki-source-ec2732e87e42daebb2c66813
    resource: repo://lib/streamer.js
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-23775c3de52f3ab95a13cb8b
    resource: repo://README.md
  - id: openwiki-source-fb257b975283d2833cd018d8
    resource: repo://ring-mqtt.js
  - id: openwiki-source-d3d66d7043f5adccd83a39b6
    resource: repo://ringstream/main.go
  - id: openwiki-source-565fb24f78c72c08372e9479
    resource: repo://ringstream/README.md
  - id: openwiki-source-3e62489767c8cf51a25a42cd
    resource: repo://ringstream/session.go
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# Ring-MQTT Quickstart

This repository is the fork preview of Ring-MQTT 6. It bridges one Ring account's devices to MQTT and Home Assistant (including automatic Home Assistant MQTT discovery), and runs a Go `ringstream` helper that serves live camera streams and recorded events over RTSP. Documentation here describes the current code and tests as they are, not historical migration notes.

## Main components and entry points

| Area | Entry point | Responsibility |
| --- | --- | --- |
| Runtime | `ring-mqtt.js` → `lib/main.js` | Loads configuration/private state, authenticates to Ring, starts the web sign-in UI when needed, and connects the runtime via singletons sharing `utils.event`. |
| Configuration and state | `lib/config.js`, `lib/mqtt-options.js`, `lib/state.js`, `init-ring-mqtt.js` | Mode-specific config loading, validated MQTT/TLS options, serialized atomic persistence of refresh token and per-device settings, and an interactive bootstrap CLI. |
| Ring and MQTT bridge | `lib/ring.js`, `lib/mqtt.js`, `lib/state.js`, `lib/process-handlers.js` | Ring client/token lifecycle, discovery of locations and adapters, MQTT connection and command routing, availability/republish behavior, stale-topic cleanup, and graceful shutdown. |
| Sign-in UI | `lib/web-service.js`, `lib/web-template.js` | Browser login and 2FA flow, add-on ingress admin gating, rate limiting, and handing a verified refresh token back to `ring.init`. |
| Device adapters | `devices/` | Translate Ring devices and location modes into Home Assistant MQTT entities, state publishing, commands, and adapter-specific features. |
| Camera media | `devices/camera.js`, `lib/streamer.js` | Camera snapshots, event selection/recording URL resolution, live/event stream entities, and supervision of the ringstream helper over a loopback control socket. |
| RTSP/WebRTC helper | `ringstream/` (Go) | On-demand RTSP server, Ring signaling/ticket WebRTC sessions, RTP reorder/resync/keyframe handling, NTP timestamp mapping, FFmpeg event playback, and control protocol. |
| Deployment | `Dockerfile`, `init/s6/`, `init/systemd/`, `scripts/` | Container image build and s6 startup/add-on hooks, branch override script, and host systemd unit. |
| Verification | `test/`, `ringstream/*_test.go`, `.github/workflows/ci.yml` | Node ESLint/no-sandbox Chrome and `node --test` checks; Go gofmt/vet/race tests; workflow linting. |

## End-to-end flow

```mermaid
flowchart LR
  CFG[config + state] --> AUTH[Ring sign-in / saved token]
  AUTH -->|ring_api_state connected| MQTT[MQTT client]
  MQTT -->|mqtt_state connected| DISC[Discover locations + adapters]
  DISC --> DEV[Device adapters]
  DEV -->|discovery, state, availability| HA[Home Assistant / MQTT broker]
  HA -->|command topics| DEV
  DISC -->|cameras found| ST[streamer supervisor]
  ST -->|loopback control socket| RS[ringstream Go helper]
  RS -->|RTSP :8554| CAM[Live/recorded camera media]
  ST <-->|tickets + recording URLs| RING[Ring REST session]
```

1. Configuration and private state load for the detected `RUNMODE` (`standard`, `docker`, or `addon`).
2. With a saved refresh token, startup waits for network access, creates the Ring client, verifies the profile, persists rotated tokens, and reauthenticates the same account when a new token is submitted. Without a valid token, the web sign-in UI handles credentials/2FA.
3. Once Ring connects, the MQTT client starts. When MQTT connects, Ring locations and supported devices are discovered and mapped to adapters; adapters publish Home Assistant discovery/state/availability, and non-retained MQTT commands route back through `utils.event` to adapter command handlers.
4. If cameras exist, the Node supervisor starts `ringstream` and registers `<deviceId>_live` and `<deviceId>_event` paths over a loopback WebSocket. The helper activates streams on demand from RTSP clients or from MQTT stream switches, requests signaling tickets or recording URLs from Node (the only process with the Ring session), and reports stream state back.
5. Signals and uncaught exit handlers stop the helper, mark online devices offline, and exit.

Note that the old Node WebRTC worker pipeline under `lib/streaming/` is no longer present (the directory contains only a stale codemap). Live media processing is implemented in the Go `ringstream` helper, which uses direct RTP publishing to its RTSP server rather than the earlier werift/FFmpeg live path; FFmpeg remains in use for recorded event playback and optional transcoding.

## Where to read next

- **Configuration, state, bootstrap:** `/openwiki/runtime/configuration-and-state.md` — mode-specific paths, MQTT/TLS validation, credential handling, atomic serialized state writes, and `init-ring-mqtt.js`.
- **Authentication and web sign-in:** `/openwiki/runtime/ring-authentication.md` — SDK token rotation, same-account reauthentication, outage recovery, ingress/2FA security, and startup failures.
- **MQTT bridge and lifecycle:** `/openwiki/runtime/mqtt-and-device-lifecycle.md` — event bus wiring, discovery, hub gating, publishing/reconnect, command routing, cleanup, and shutdown.
- **Device adapters and entities:** `/openwiki/devices/device-adapters-and-entities.md` — adapter hierarchy, discovery generation, polled/socket/gating, child devices, modes panel, and extension seams.
- **Camera media pipeline:** `/openwiki/media/camera-media-pipeline.md` — snapshots, event selection and URL expiry, streamer supervision, and the control protocol.
- **ringstream Go helper:** `/openwiki/ringstream/ringstream-service.md` — flags/validation, RTSP server, signaling, RTP processing, event playback, and tests.
- **Deployment and verification:** `/openwiki/operations/deployment-and-verification.md` — Docker build, s6/add-on hooks, branch overrides, systemd, environment interface, and CI/test coverage.
