![ring-mqtt-logo](images/ring-mqtt-logo.png)

> **Fork preview.** This repository is a fork of [tsightler/ring-mqtt](https://github.com/tsightler/ring-mqtt). It carries the fork's v6 preview used for Home Assistant app builds, not an official ring-mqtt release. Use the [upstream project](https://github.com/tsightler/ring-mqtt) for stable releases, support and discussions.

## About
Ring LLC sells security related products such as video doorbells, security cameras, alarm systems and smart lighting devices.  The ring-mqtt project uses the Ring API (the same one used by Ring official apps) to act as a bridge between these devices and an local MQTT broker, thus allowing any automation tools that can leverage the open standards based MQTT protocol to effectively integrate with these devices.  The project also supports video streaming by providing an RTSP gateway service that allows any media client supporting the RTSP protocol to connect to a Ring camera livestream or to play back recorded events (Ring Protect subscription required for event recording playback).  Please review the full list of [supported devices and features](https://github.com/tsightler/ring-mqtt/wiki#supported-devices-and-features) for more information on current capabilities.

## Installation and Configuration
Run the fork with Node 24, its locked dependencies (`npm ci`), and the bundled Ring client. The AMD64 image builds `ringstream` and installs system FFmpeg with H.264, AAC and Opus support. For a host installation, build the matching helper with `cd ringstream && go build -o ringstream .` and install FFmpeg on `PATH`.

For LAN playback, configure **both** `livestream_user` and `livestream_pass`. Without a complete pair the listener binds only to loopback. A network reader cannot publish. Processes sharing the server's loopback interface are trusted to publish event playback. RTSP is unencrypted; expose port 8554 only to trusted viewers. In Home Assistant Generic Camera, use the `stream_Source` address and enter the reader credentials in the separate fields.

Discovery and ordinary states are retained. Camera info, sensitive attributes, snapshot images and signed recording URLs are not. Non-retained updates do not erase older retained payloads. Before migrating, stop the old producer and publish an **empty retained payload to each exact affected camera topic**: `info/state`, `wireless/attributes`, `motion/attributes`, `ding/attributes`, `event_select/attributes`, `snapshot/image` and `snapshot/attributes` under the camera's configured device prefix. Leave unrelated topics intact. Rotate any credentials previously published; broker cleanup cannot erase subscriber backups.

### Migrating retained alarm discovery

1. Stop the old Ring-MQTT producer. Keep the affected Home Assistant alarm controls and automations out of use until you verify the migration.
2. Start the upgraded producer and check each affected retained alarm discovery topic for a replacement without the literal code. An offline hub can delay discovery and leave the old payload on a topic that is still in use. If you cannot confirm safe replacement, stop the upgraded producer too and publish an **empty retained payload** only to each affected old `homeassistant/alarm_control_panel/<locationId>/<deviceId>_<entity>/config` topic. Leave all other topics intact. Clearing a discovery topic can remove its Home Assistant entity and that entity's registry settings, so prefer an in-place replacement when you can verify it.
3. Change any code previously retained, then start or restart only the upgraded producer. Wait for the expected alarms to rediscover with the same `unique_id`. Before using the controls, verify that each affected topic has either been replaced with discovery containing no secret or, if no longer used, has no retained payload.

With `disarm_code` configured, Home Assistant still prompts for the code. Ring-MQTT checks it in Home Assistant's non-retained disarm command. Other MQTT clients must send non-retained JSON with `action` set to `DISARM` and `code` set to the configured code as a string. Without a configured code, plain `DISARM` still works. Non-retained commands can still appear in MQTT debug logs.

Ring-MQTT opens a clean MQTT session, restores its subscriptions on reconnect, and ignores retained command deliveries. Device filters still remove stale MQTT discovery and state topics; local device settings are kept even when the device is absent from discovery.

**Rollback:** Do not start a version that retains the literal `disarm_code`, including `55a4fa1`, with a code configured. It would store even a newly rotated code again. If you must roll back to such a version, stop the upgraded producer, unset the code before starting the old version, and keep the affected alarm controls out of use, since they will no longer require a code. Before starting any version that processes retained commands, clear retained payloads only on the exact affected command topics.

Force Reauthentication renews the login for the same Ring account. For the fork's migration gates, pins and rollback, see [the v6 trunk handoff](docs/v6-trunk.md). Logging guidance for contributors is in [docs/logging-best-practices.md](docs/logging-best-practices.md). The [upstream wiki](https://github.com/tsightler/ring-mqtt/wiki) covers general installation and configuration.

## Support and Feature Discussions
Due to ongoing challenges with poor quality, AI written Issues and Pull Requests, with little to no human insight or understanding, I've decided to restrict those to collaborators only for now.  If you are seeking help or have a feature request or suggestion, please use the appropriate [discussion group](https://github.com/tsightler/ring-mqtt/discussions).

#### IMPORTANT NOTE - Please read
Ring devices are sold as cloud based devices and this project uses the same cloud based API used by the Ring apps, it does not enable local control of Ring devices as there is no known facility to do so.  While using this project does not technically require a Ring Protect subscription, many capabilities are not possible without a subscription and this project is not intended as a way to bypass this requirement.  If you don't like cloud powered devices my suggestion is to not purchase them.

## License

MIT, see [LICENSE](LICENSE). Upstream copyright and license notices are retained.
