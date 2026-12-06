![ring-mqtt-logo](https://raw.githubusercontent.com/tsightler/ring-mqtt/dev/images/ring-mqtt-logo.png)

## About
Ring LLC sells security related products such as video doorbells, security cameras, alarm systems and smart lighting devices.  The ring-mqtt project uses the Ring API (the same one used by Ring official apps) to act as a bridge between these devices and an local MQTT broker, thus allowing any automation tools that can leverage the open standards based MQTT protocol to effectively integrate with these devices.  The project also supports video streaming by providing an RTSP gateway service that allows any media client supporting the RTSP protocol to connect to a Ring camera livestream or to play back recorded events (Ring Protect subscription required for event recording playback).  Please review the full list of [supported devices and features](https://github.com/tsightler/ring-mqtt/wiki#supported-devices-and-features) for more information on current capabilities.

## Installation and Configuration
Video streaming requires the system `ffmpeg` executable on `PATH`, with the `libx264`, `libopus` and `aac` encoders. The Home Assistant package supplies it separately.

Network RTSP playback requires both `livestream_user` and `livestream_pass` and the Ring-MQTT build of go2rtc. The Dockerfile builds it from stable go2rtc `v1.10.0` with [the publisher restriction](scripts/go2rtc-rtsp.patch). For another installation, run `sh scripts/build-go2rtc.sh /absolute/path/to/go2rtc` with Go, Git and the output directory available, then put the resulting `go2rtc` on `PATH`. With stock go2rtc, playback stays on loopback and Ring-MQTT logs the reason. A network viewer cannot publish; FFmpeg publishes via loopback, so any process sharing that loopback interface must be trusted. RTSP credentials and media travel without TLS. Keep port `8554` unpublished unless explicitly needed, and restrict network access to trusted viewers. Keep RTSP usernames free of `:` for compatibility with Basic authentication.

The build produces two files. Standalone and Greenfield packages must install both `go2rtc` and `go2rtc.LICENSE` together (the fork image installs both in `/usr/local/bin`). The notice is copied byte-for-byte from [go2rtc `v1.10.0`](https://github.com/AlexxIT/go2rtc/blob/e220416fd477324be6d4e85491b1b2903a8bf4ee/LICENSE); its SHA-256 is `b0dcf4855af5a72b4dfbd9117c207b330f4cc35658576a0b5351d6e2becac546`.

The camera's MQTT `stream_Source` attribute contains the RTSP address without credentials. For Home Assistant, set up Generic Camera manually: use that address as the stream source and enter `livestream_user` and `livestream_pass` in the separate username and password fields. Clients that previously used `stream_Source` as an authenticated URL must now supply credentials separately. If an earlier version published your credentials, rotate them: republishing cannot remove copies already saved by subscribers or in backups.

The fork's `main` branch and test add-on `2026.12.6` publish camera info without MQTT retain. If you previously used a build that retained camera info (such as the `dev` branch), stop that build and clear each affected retained camera `info/state` topic once by publishing a retained empty payload to that exact topic. Then start the updated build.

To check the actual media server without Ring or Home Assistant, set `GO2RTC_BIN` to the built executable and run `node --test test/go2rtc-{startup,rtsp}.test.js` under Node 24. The RTSP test needs FFmpeg and a non-loopback local IPv4 interface. It exercises authenticated live and event playback with synthetic audio/video and verifies that the reader cannot publish.

MQTT service credentials are consumed at discovery and are not passed to the camera worker, go2rtc or FFmpeg. This limits environment inheritance; the worker still shares the application's process, and local processes with access to private configuration files remain trusted.

Force Reauthentication renews the Ring login for the same account. Switching Ring accounts in a running process is not supported.
Please refer to the [ring-mqtt project wiki](https://github.com/tsightler/ring-mqtt/wiki) for complete documentation on the various installation methods and configuration options.

### Runtime dependency limits

- [Ring Client API 14.3.0](https://registry.npmjs.org/ring-client-api/14.3.0) is the latest stable SDK. It supports Node.js 20, 22 and 24, so use Node.js 24 LTS rather than Node.js 26. The SDK pins Werift `0.22.4` and requires Undici 7; the application's own streaming adapter uses Werift `0.29.3`. The SDK pin causes the remaining npm audit findings for Werift and its `ip` dependency.
- Stock go2rtc `v1.10.0` includes Gorilla WebSocket `1.5.3`, affected by [GO-2026-6278](https://pkg.go.dev/vuln/GO-2026-6278). The Ring-MQTT build compiles only the RTSP/exec entry point and omits Gorilla. When running stock go2rtc on loopback, Ring-MQTT enables only the RTSP and exec modules.
- [Push Receiver 4.4.0](https://registry.npmjs.org/@eneris%2fpush-receiver/4.4.0) requires Protobuf.js 7. The lockfile uses `7.6.6` and Undici `7.30.5`: the standalone stable releases Protobuf.js `8.8.1` and Undici `8.14.1` fall outside the respective dependency ranges. Revisit these pins when stable upstream releases declare support.

## Support and Feature Discussions
Due to ongoing challenges with poor quality, AI written Issues and Pull Requests, with little to no human insight or understanding, I've decided to restrict those to collaborators only for now.  If you are seeking help or have a feature request or suggestion, please use the appropriate [discussion group](https://github.com/tsightler/ring-mqtt/discussions).

#### IMPORTANT NOTE - Please read
Ring devices are sold as cloud based devices and this project uses the same cloud based API used by the Ring apps, it does not enable local control of Ring devices as there is no known facility to do so.  While using this project does not technically require a Ring Protect subscription, many capabilities are not possible without a subscription and this project is not intended as a way to bypass this requirement.  If you don't like cloud powered devices my suggestion is to not purchase them.
