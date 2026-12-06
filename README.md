![ring-mqtt-logo](images/ring-mqtt-logo.png)

## About
Ring LLC sells security related products such as video doorbells, security cameras, alarm systems and smart lighting devices.  The ring-mqtt project uses the Ring API (the same one used by Ring official apps) to act as a bridge between these devices and an local MQTT broker, thus allowing any automation tools that can leverage the open standards based MQTT protocol to effectively integrate with these devices.  The project also supports video streaming by providing an RTSP gateway service that allows any media client supporting the RTSP protocol to connect to a Ring camera livestream or to play back recorded events (Ring Protect subscription required for event recording playback).  Please review the full list of [supported devices and features](https://github.com/tsightler/ring-mqtt/wiki#supported-devices-and-features) for more information on current capabilities.

## Installation and Configuration
Run the fork with Node 24, its locked dependencies (`npm ci`), and the bundled Ring client. The AMD64 image builds `ringstream` and installs system FFmpeg with H.264, AAC and Opus support. For a host installation, build the matching helper with `cd ringstream && go build -o ringstream .` and install FFmpeg on `PATH`.

For LAN playback, configure **both** `livestream_user` and `livestream_pass`. Without a complete pair the listener binds only to loopback. A network reader cannot publish. Processes sharing the server's loopback interface are trusted to publish event playback. RTSP is unencrypted; expose port 8554 only to trusted viewers. In Home Assistant Generic Camera, use the `stream_Source` address and enter the reader credentials in the separate fields.

Discovery and ordinary states are retained. Camera info, sensitive attributes, snapshot images and signed recording URLs are not. Non-retained updates do not erase older retained payloads. Before migrating, stop the old producer and publish an **empty retained payload to each exact affected topic**: camera `info/state`, `wireless/attributes`, `motion/attributes`, `ding/attributes`, `event_select/attributes`, `snapshot/image` and `snapshot/attributes` under the camera's configured device prefix. Leave discovery and other devices' topics intact. Rotate any credentials previously published; broker cleanup cannot erase subscriber backups.

Force Reauthentication renews the login for the same Ring account. For the fork's migration gates, pins and rollback, see [the v6 trunk handoff](docs/v6-trunk.md). The [upstream wiki](https://github.com/tsightler/ring-mqtt/wiki) covers general installation and configuration.

## Support and Feature Discussions
Due to ongoing challenges with poor quality, AI written Issues and Pull Requests, with little to no human insight or understanding, I've decided to restrict those to collaborators only for now.  If you are seeking help or have a feature request or suggestion, please use the appropriate [discussion group](https://github.com/tsightler/ring-mqtt/discussions).

#### IMPORTANT NOTE - Please read
Ring devices are sold as cloud based devices and this project uses the same cloud based API used by the Ring apps, it does not enable local control of Ring devices as there is no known facility to do so.  While using this project does not technically require a Ring Protect subscription, many capabilities are not possible without a subscription and this project is not intended as a way to bypass this requirement.  If you don't like cloud powered devices my suggestion is to not purchase them.
