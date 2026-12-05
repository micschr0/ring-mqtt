![ring-mqtt-logo](https://raw.githubusercontent.com/tsightler/ring-mqtt/dev/images/ring-mqtt-logo.png)

## About
Ring LLC sells security related products such as video doorbells, security cameras, alarm systems and smart lighting devices.  The ring-mqtt project uses the Ring API (the same one used by Ring official apps) to act as a bridge between these devices and an local MQTT broker, thus allowing any automation tools that can leverage the open standards based MQTT protocol to effectively integrate with these devices.  The project also supports video streaming by providing an RTSP gateway service that allows any media client supporting the RTSP protocol to connect to a Ring camera livestream or to play back recorded events (Ring Protect subscription required for event recording playback).  Please review the full list of [supported devices and features](https://github.com/tsightler/ring-mqtt/wiki#supported-devices-and-features) for more information on current capabilities.

## Installation and Configuration
Video streaming requires the system `ffmpeg` executable on `PATH`, with the `libx264`, `libopus` and `aac` encoders. The Home Assistant package supplies it separately.

Force Reauthentication renews the Ring login for the same account. Switching Ring accounts in a running process is not supported.
Please refer to the [ring-mqtt project wiki](https://github.com/tsightler/ring-mqtt/wiki) for complete documentation on the various installation methods and configuration options.

### Runtime dependency limits

- [Ring Client API 14.3.0](https://registry.npmjs.org/ring-client-api/14.3.0) is the latest stable SDK. It supports Node.js 20, 22 and 24, so use Node.js 24 LTS rather than Node.js 26. The SDK pins Werift `0.22.4` and requires Undici 7; the application's own streaming adapter uses Werift `0.29.3`. The SDK pin causes the remaining npm audit findings for Werift and its `ip` dependency.
- [Push Receiver 4.4.0](https://registry.npmjs.org/@eneris%2fpush-receiver/4.4.0) requires Protobuf.js 7. The lockfile uses `7.6.6` and Undici `7.30.5`: the standalone stable releases Protobuf.js `8.8.1` and Undici `8.14.1` fall outside the respective dependency ranges. Revisit these pins when stable upstream releases declare support.

## Support and Feature Discussions
Due to ongoing challenges with poor quality, AI written Issues and Pull Requests, with little to no human insight or understanding, I've decided to restrict those to collaborators only for now.  If you are seeking help or have a feature request or suggestion, please use the appropriate [discussion group](https://github.com/tsightler/ring-mqtt/discussions).

#### IMPORTANT NOTE - Please read
Ring devices are sold as cloud based devices and this project uses the same cloud based API used by the Ring apps, it does not enable local control of Ring devices as there is no known facility to do so.  While using this project does not technically require a Ring Protect subscription, many capabilities are not possible without a subscription and this project is not intended as a way to bypass this requirement.  If you don't like cloud powered devices my suggestion is to not purchase them.
