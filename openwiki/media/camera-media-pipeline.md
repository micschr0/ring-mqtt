---
type: workflow
title: Camera Media Pipeline and ringstream Supervision
description: End-to-end flow for Ring camera snapshots, event recordings, live streaming, Node supervision of the ringstream helper, and the loopback control protocol between them.
tags: [camera, media, rtsp, ringstream, streaming, events]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T07:47:39.358Z
sources:
  - id: openwiki-source-bffc6a0c87aaf2bcb39ba8cc
    resource: repo://devices/camera.js
  - id: openwiki-source-ec2732e87e42daebb2c66813
    resource: repo://lib/streamer.js
  - id: openwiki-source-7e6abb6577c4cd283206381b
    resource: repo://lib/utils.js
  - id: openwiki-source-3eb8db98a104788dfe07c37a
    resource: repo://ringstream/control_test.go
  - id: openwiki-source-76f2bb4ed7e5100467ed71ee
    resource: repo://ringstream/control.go
  - id: openwiki-source-ac683ec75e0b5b0ff5719368
    resource: repo://test/recording-discovery.test.js
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# Camera Media Pipeline and ringstream Supervision

Camera support is split across the `Camera` adapter (`devices/camera.js`), the Node `Streamer` supervisor (`lib/streamer.js`), and the Go `ringstream` helper. The Node process remains the only component with an authenticated Ring session: it publishes entities and state, resolves snapshots and recording URLs, and mints live signaling tickets. `ringstream` owns the RTSP server, starts sessions on demand, receives tickets/recordings from Node over a loopback WebSocket, and reports stream state back.

## Camera adapter responsibilities

`Camera` extends `RingPolledDevice` in category `camera`. It defines the camera, motion/ding binary sensors, live and event-stream switches, event selector, snapshot controls, video mode, and optional light/siren/diagnostics entities. Saved per-device state persists snapshot mode/auto-interval/interval, event selection, video mode, and motion/ding durations.

### Snapshots

Snapshot mode determines whether ding, motion, and interval snapshots are enabled; `Auto` uses interval snapshots only on wired cameras. Interval refreshes run on a timer while the device is online and not in an active motion ding, and push notifications trigger motion/ding snapshot fetches (using the notification image UUID when available). `refreshSnapshot()` retries failed fetches up to three times, skips battery-camera fetches without a UUID, caches the image and type/timestamp, and publishes a non-retained image plus JSON attributes. On-demand `take_snapshot` commands are rate-limited to one every 10 seconds. Snapshot images are published binary without retained state and with debug payload masking.

### Event selection and recording URLs

The `event_select` entity offers numbered `Ding`, `Motion`, `Person`, and `On-demand` selections, each with an optional `(Transcoded)` variant. Selection state is parsed into event type, ordinal, and transcode flag. On discovery, on every third polled update (~one minute), and whenever the selection changes, `updateEventStreamUrl()` resolves the selected event from Ring history, calculates URL expiry (two-thirds of S3 `X-Amz-Expires` when present, otherwise ten minutes), and updates `recordingUrl`, `eventId`, and expiration. "Person" lookups page through motion history (up to four pages of 50) and filter ready events with `person_detected`; other event types request only the needed count. If no playable event is available the adapter records `<Recording Not Found>` and clears the event ID. Transcoded selections request Ring's transcode download service and poll until `done` or timeout, publishing `<Transcoding in Progress>` while pending.

Concurrent asynchronous lookups are guarded by a request-ID token (`eventRecordingRequest`): a late history, transcode, or error result from an older lookup is discarded and cannot overwrite a newer selection. The focused recording-discovery tests cover this stale-response behavior, pagination for person recordings, and recovery when history has no playable video.

### Live media streaming

Live streams are requested through the `stream` MQTT switch or directly by an RTSP client connecting to `/ringstream`. Turning the switch on calls `streamer.startStream(deviceId)`, which pins the live path in `ringstream` so it stays open without an RTSP reader; turning it off sends `stop`. The event-switch commands work the same way with kind `event`. Stream status updates from the helper (`activating`, `active`, `failed`, `inactive`) are stored on the camera and reflected as `ON` for `activating`/`active` and `OFF` otherwise, with status exposed as attributes.

`Camera` resolves live video codec from `video_mode`: `Compatible` always requests H.264, while `Optimal` requests H.265 only when the camera reports HEVC enabled. Changing `video_mode` saves state, updates the discovery/state topic, and pushes the camera list to the helper; active streams must be restarted to apply the change.

The adapter advertises an RTSP source URL in the camera `info` attributes using the deployment-specific host base (addon `ADDONHOSTNAME`, Docker host IP, or resolved host FQDN): `rtsp://<host>:8554/<deviceId>_live`. It deliberately excludes RTSP credentials from that published attribute, as verified by the recording-discovery test.

## Streamer supervisor (Node)

`lib/streamer.js` starts when discovery finds cameras. It keeps a `Map` of camera paths to adapters for both `<deviceId>_live` and `<deviceId>_event`. If the helper is already running, new camera lists are pushed over the existing control connection rather than restarting the helper.

The supervisor binds a `WebSocketServer` on `127.0.0.1:51883` at path `/ringstream` and spawns `ringstream/ringstream` with:

- `-daemon`
- `-control-url ws://127.0.0.1:51883/ringstream`
- `-rtsp-listen :8554`
- `-ffmpeg ffmpeg`

The child environment starts as `{ PATH: process.env.PATH }` from `utils.mediaEnvironment()`; configured `livestream_user`/`livestream_pass` are added as `RING_RTSP_USER`/`RING_RTSP_PASS` so credentials are not visible in process arguments. Helper stdio is piped to debug logging. If the helper exits while `started !== 'shutdown'`, it restarts after five seconds. `shutdown()` marks the supervisor shut down, kills the helper, and closes the control server.

## Loopback control protocol

The WebSocket protocol is JSON messages with a `type` field. The helper initiates each connection with `hello`, and Node replies with the full `cameras` list (path, name, camera ID, video codec) on every connection, allowing either side to restart without losing camera registrations. `ringstream` registers cameras from this message and uses the path to look up stream configuration.

| Direction | Message | Purpose |
| --- | --- | --- |
| helper → Node | `hello` | Request camera registration after connect/reconnect |
| Node → helper | `cameras` | Replace registered camera map |
| helper → Node | `ticket_request` with `id`, `path` | Ask Node to mint a Ring live signaling ticket |
| Node → helper | `ticket` with `id`, `ticket`/`error` | Ticket response matched by request ID |
| helper → Node | `recording_request` with `id`, `path` | Ask Node to resolve the selected event recording |
| Node → helper | `recording` with `id`, `recordingUrl`, `transcode`, `description`/`error` | Recording URL plus transcode decision |
| helper → Node | `state` with `path`, `status` | Stream lifecycle status for MQTT entities |
| Node → helper | `start`/`stop` with `path` | Pin/unpin a stream requested via the MQTT switch |

Node handles ticket requests by calling the matching camera's `getSignalingTicket()`, which POSTs to Ring's `clap/ticket/request/signalsocket` endpoint and maps a 403 response to a Modes-blocked explanation; missing cameras or errors are returned as structured `error` fields. Recording requests call `getEventRecording()`, which resolves the current selection and decides whether playback needs transcoding (transcoded selections or HEVC recordings in Compatible mode). The helper bounds each request with a 20-second reply timeout, correlates replies by UUID, rejects unknown camera paths before asking Node, and fails all pending requests promptly if the control connection drops. Focused Go control tests exercise real WebSocket handshakes for registration, ticket flow, error propagation, and default codec behavior.

## Security and failure boundaries

- The control server listens only on loopback; RTSP is the network-facing interface (`:8554`) and can require reader authentication through `RING_RTSP_USER`/`RING_RTSP_PASS`.
- Ring tokens and REST access never cross to the helper. Only short-lived signaling tickets and signed recording URLs are returned on demand, and `ringstream` does not cache credentials.
- Camera codec changes propagate through `sendCameras()` without restarting the helper.
- Stream state is push-driven from the helper to the camera adapter, so MQTT entity state reflects activation and failure reported by the Go side rather than Node-local assumptions.
- The old `lib/streaming/` WebRTC/FFmpeg worker files are no longer present in this fork; live media handling lives in `ringstream` and Node only supervises it and supplies authenticated resources.
