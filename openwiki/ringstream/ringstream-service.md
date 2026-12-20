---
type: system
title: ringstream Go Helper
description: Architecture of the Go RTSP/WebRTC helper, including entrypoints and flags, RTSP server and on-demand streams, Ring signaling and RTP processing, event playback via FFmpeg, and its test coverage.
tags: [ringstream, go, rtsp, webrtc, media, events]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T07:47:39.358Z
sources:
  - id: openwiki-source-c6463c04d8adfcde2b537d63
    resource: repo://ringstream/auth_test.go
  - id: openwiki-source-3eb8db98a104788dfe07c37a
    resource: repo://ringstream/control_test.go
  - id: openwiki-source-76f2bb4ed7e5100467ed71ee
    resource: repo://ringstream/control.go
  - id: openwiki-source-2e2d1b1a22a5c2ec59c9c20b
    resource: repo://ringstream/daemon.go
  - id: openwiki-source-79f81769718f42403b46c217
    resource: repo://ringstream/event_test.go
  - id: openwiki-source-d95638d6a183e7f3f5d18b64
    resource: repo://ringstream/event.go
  - id: openwiki-source-c5780287c149d05fb59ac5c8
    resource: repo://ringstream/ffmpeg.go
  - id: openwiki-source-d3d66d7043f5adccd83a39b6
    resource: repo://ringstream/main.go
  - id: openwiki-source-7f1cfe6d9d1947e883cbef2a
    resource: repo://ringstream/params_test.go
  - id: openwiki-source-45211e17465da5d6e9d8b90f
    resource: repo://ringstream/params.go
  - id: openwiki-source-07a290e18135ed3bbb2082b1
    resource: repo://ringstream/reorder_test.go
  - id: openwiki-source-7ebc900fa1dc05e61924bb0b
    resource: repo://ringstream/reorder.go
  - id: openwiki-source-58e084f285e21414511b8480
    resource: repo://ringstream/resync_test.go
  - id: openwiki-source-05255b9b4146acca155466a1
    resource: repo://ringstream/resync.go
  - id: openwiki-source-ab96137b5556b903f19c9de4
    resource: repo://ringstream/rtcpclock_test.go
  - id: openwiki-source-9713d7c2b95d1dac2500b781
    resource: repo://ringstream/rtcpclock.go
  - id: openwiki-source-297f4117e93d54b35fe4c37e
    resource: repo://ringstream/server_test.go
  - id: openwiki-source-e86b33ab787a12b92ea24855
    resource: repo://ringstream/server.go
  - id: openwiki-source-3e62489767c8cf51a25a42cd
    resource: repo://ringstream/session.go
  - id: openwiki-source-a18f6dc7b837aa949a6d475c
    resource: repo://ringstream/signaling.go
  - id: openwiki-source-12b7babad3dbf78486e98b9c
    resource: repo://ringstream/udp.go
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# ringstream Go Helper

`ringstream` is a single Go binary that terminates a Ring WebRTC session and republishes it over RTSP so Home Assistant, go2rtc, or an NVR can consume live or recorded camera media. It runs either as a one-shot process or, in production, as a daemon supervised by Node that serves every camera through one RTSP server and obtains Ring tickets/recording URLs over a loopback control socket.

## Entrypoints, configuration, and validation

`main()` parses flags and then either runs `runDaemon` (`-daemon`) or a single `runSession`. Key flags cover the control URL, RTSP listen address, reader credentials, camera name/ID, signaling ticket, publish URL, video codec, transport, FFmpeg path, and reorder tuning. Sensitive values prefer environment variables over command-line flags to keep them out of process listings: `RING_TICKET`, `RING_FFMPEG`, `RING_RTSP_USER`, and `RING_RTSP_PASS`. In daemon mode, credentials default to empty (disabling RTSP authentication) unless both user and password are provided.

`sessionConfig.validate()` owns defaults so daemon-constructed sessions behave like CLI ones: reorder wait defaults to 150 ms (negative disables reordering), max to 400 ms, depth to 512; a nil state callback prints `status <s>`; codec must be `h264` or `h265`; transport must be `direct`, `rtsp`, or `udp` (non-direct requires FFmpeg); a ticket and non-zero camera ID are required; and a publish URL is required unless the session serves its own RTSP readers.

Daemon startup wires the control client, the RTSP server's live and event activation functions, and pin/unpin callbacks for the MQTT stream switches. It starts the RTSP server, handles SIGINT/SIGTERM, and runs the control reconnect loop until shutdown.

## RTSP server and stream lifecycle

`streamServer` wraps gortsplib with a larger write queue (4096 packets) for bursts from Ring and ultrafast transcodes. When credentials are incomplete, `newStreamServer` forces the listen address to loopback so an unauthenticated server is not exposed on the network. Authorization is checked on `DESCRIBE` and `SETUP` before obtaining a stream, so an unauthenticated request cannot activate a Ring session. Publishing (`SETUP` in pre-record state and `ANNOUNCE`) is restricted to loopback connections, and only to an event path this server already started.

RTSP `DESCRIBE`/`SETUP` for an idle path calls `obtain()`, which creates a per-path `servedStream`, runs its activation goroutine, and waits up to 15 seconds for the stream to become describable. Paths ending in `_event` dispatch to event playback; all others activate a live Ring session via the control client. A panic in any stream is recovered and reported as that stream's failure so one camera cannot crash the daemon. `OnPlay` counts readers and closes a stream's `playing` signal for the reader-ready gate. `OnSessionClose` decrements the reader count and shuts the stream down when the last reader leaves, unless the path was pinned by the MQTT switch; `pin`/`unpin` hold or release a stream independently of RTSP readers.

Live packets are written with `WritePacketRTPWithNTP` after `sanitize()`. Before writing anything, a new session waits up to 5 seconds for the first reader to reach `PLAY` so the opening keyframe is not sent into an empty server stream.

## Ring WebRTC session and live flow

`newPeerConnection` registers Opus (48 kHz, stereo) and PCMU audio, exactly one offered video codec (`h264` by default with a fixed packetization/profile fmtp, or `h265` with configurable fmtp), and video RTX. Feedback advertises `nack`/`pli`/`ccm`/`transport-cc`/`goog-remb`, but the interceptor registry deliberately configures only RTCP reports and NACK—not the default TWCC sender—to match Ring's stable bandwidth behavior while still enabling loss recovery. Public STUN servers provide ICE candidates.

The session creates a signaling WebSocket to Ring's signaling host using the ticket as token and an Android user agent, sends a `live_view` offer with audio and video enabled, applies Ring's SDP answer (with a 30-second timeout), exchanges ICE candidates, and on answer sends `activate_session` plus stream options. A keepalive goroutine sends `ping` every five seconds until shutdown. The video transceiver is receive-only and audio is send/receive.

After the answer, the transport selects the output path:

- `direct` (default in daemon mode): Ring's RTP is forwarded to the RTSP server unchanged; FFmpeg is not in the path, so only Ring's native audio track exists.
- `rtsp`: FFmpeg listens for a local RTSP publication and publishes to the configured URL, copying video and producing AAC plus Opus audio tracks.
- `udp`: Ring's SDP is rewritten to reserved loopback UDP port pairs on stdin and RTP is forwarded to FFmpeg over UDP.

FFmpeg child processes receive only `PATH` in their environment—not RTSP credentials. Test `TestMediaChildEnvironment` verifies this boundary.

Tracks are collected until video and audio arrive or `trackWait` expires (5 seconds in daemon activation); missing video fails the session. Video and audio receiver goroutines read RTCP sender reports into independent `ntpClock`s (90 kHz video, codec rate audio, 48 kHz default) so outgoing packets are stamped with extrapolated capture time. Signed 32-bit RTP delta handling covers wraparound and pre-report packets fall back to current time; tests cover extrapolation, unrelated track origins, wraparound, and fallback.

### Parameter sets, pre-roll, reorder, and resync

Parameter sets (VPS/SPS/PPS for HEVC, SPS/PPS for H.264) must be in the RTSP description before a stream can be described. `paramCollector` anchors on the start of a run (VPS for HEVC, SPS for H.264), discards earlier held packets whenever a new run begins, and holds packets so the keyframe they belong to can be replayed. At startup the session sends a PLI, drains Ring's buffered pre-roll until a short read timeout marks the live edge (bounded by 10 seconds and 20,000 held packets), and re-anchors on the newest complete parameter-set run. It then creates the server stream/description, waits for a reader (up to 5 seconds), replays the held run, and seeds the video reorder sequence.

Live packet processing is layered:

1. **Sanitisation** strips WebRTC-only header extensions, CSRCs, padding bit/size so downstream receivers do not misinterpret headers.
2. **Adaptive reorder buffer** holds only out-of-order video sequence gaps while NACK repairs are in flight, releases in-order packets immediately, and estimates the hold time using RFC 6298-style mean + 4×variance clamped between the configured floor and ceiling. It counts repaired, late, and missing packets, handles 16-bit sequence wraparound and large jumps, and drops duplicates. `isReadTimeout` recognizes pion's timeout error as a deadline expiry rather than track death.
3. **Frame assembly and keyframe resync** (`videoResync`) accumulates each access unit until its slice completes, discards the whole frame when a gap occurs mid-frame or mid-keyframe run, requests a fresh keyframe via RTCP PLI (rate-limited to 300 ms), and holds video output until a complete random-access frame arrives. It does not rewrite sequence numbers, so downstream loss trackers still observe gaps. For HEVC it can validate slices/POC using parsed SPS/PPS, including detection of missing slices in recorded MP4 playback. Before the first keyframe it discards video but still forwards audio.

The video pump passes completed frames through resync before writing, stamping them with the video `ntpClock`; audio bypasses resync and the reorder buffer. PLIs are requested at startup, retried every 200 ms up to 20 times until a keyframe appears, and triggered by resync on unrepairable loss. Shutdown closes the stop channel, closes the sink/signaling/peer connection, and reports `inactive`; status callbacks report `active` once publishing is ready.

## Recorded event playback

For `_event` paths, `runEvent` asks Node for the selected recording (loopback URLs only; Node returns an error if unavailable) and requires FFmpeg. It runs FFmpeg with `-re -i <recordingUrl>`, maps video plus two audio streams, and publishes to `rtsp://127.0.0.1:<rtsp-port>/<path>` over TCP. If transcoding is required (Ring downloadable transcodes have sparse keyframes, or HEVC in compatible mode), video is re-encoded with libx264 at a short GOP (`-g 20 -keyint_min 10 -crf 23 -preset ultrafast`); otherwise video is copied. Audio stream 0 is copied and stream 1 is encoded as Opus.

`OnAnnounce` accepts FFmpeg's publication only from loopback and only when the server has an active playback waiting for that `_event` path. `OnRecord` forwards audio packets through sanitise and feeds video through `eventVideoNormalizer` (splits HEVC AP / H.264 STAP-A aggregates into single-NAL packets and injects VPS/SPS/PPS before keyframes when FFmpeg moved them to global headers) followed by `videoResync`, so incomplete recorded frames never reach downstream decoders. FFmpeg exiting normally ends playback with state `inactive`; early exit or failure before publishing reports `failed`.

## Control client behavior

The daemon continuously reconnects to Node's control socket with exponential backoff up to 15 seconds, resetting after a successful connection. It sends `hello` immediately, receives the full camera registration map, and uses UUID-correlated pending requests with a 20-second `ticketWait`. Connection loss fails all pending requests so blocked RTSP `DESCRIBE` calls return promptly. `reportState` sends stream lifecycle updates over the socket; `start`/`stop` messages map to RTSP pin/unpin. Tests cover real WebSocket registration, ticket success/failure propagation, unknown-camera rejection, and default codec selection.

## Test coverage

Go tests live beside the implementation: `control_test.go` for the control socket, `auth_test.go` for reader/publisher boundaries, child environment isolation and unauthenticated activation; `server_test.go` for reader release, pinning, and wait-ready; `event_test.go` for playback authorization and video normalization; `params_test.go` for parameter-run anchoring; `reorder_test.go` for repair budgets, timeout classification, duplicates, and wraparound; `resync_test.go` for frame assembly, keyframes, PLI throttling, and missing slices; `rtcpclock_test.go` for sender-report clock mapping; plus session defaults/environment and panic-safe helper tests.
