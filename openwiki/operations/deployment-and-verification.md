---
type: operations
title: Deployment and Verification Model
description: Container and systemd startup paths, environment detection, branch override behavior, and the repository's lint/test verification model for Node and Go components.
tags: [deployment, docker, s6, systemd, ci, testing]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T07:47:39.358Z
sources:
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-276795f6d5ad19adb078c64e
    resource: repo://eslint.config.js
  - id: openwiki-source-fbb9b0b5f2893052269ab240
    resource: repo://init/s6/cont-init.d/ring-mqtt.sh
  - id: openwiki-source-e4e647cbffa2bf1ff34e108a
    resource: repo://init/s6/services.d/ring-mqtt/finish
  - id: openwiki-source-d33aa52217e4ebc453814dbf
    resource: repo://init/s6/services.d/ring-mqtt/run
  - id: openwiki-source-f2c26a36409f06dbdf7a54ba
    resource: repo://init/systemd/ring-mqtt.service
  - id: openwiki-source-f6f99b85088f1716c38ca8bf
    resource: repo://lib/config.js
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-c6463c04d8adfcde2b537d63
    resource: repo://ringstream/auth_test.go
  - id: openwiki-source-3eb8db98a104788dfe07c37a
    resource: repo://ringstream/control_test.go
  - id: openwiki-source-79f81769718f42403b46c217
    resource: repo://ringstream/event_test.go
  - id: openwiki-source-7f1cfe6d9d1947e883cbef2a
    resource: repo://ringstream/params_test.go
  - id: openwiki-source-07a290e18135ed3bbb2082b1
    resource: repo://ringstream/reorder_test.go
  - id: openwiki-source-58e084f285e21414511b8480
    resource: repo://ringstream/resync_test.go
  - id: openwiki-source-ab96137b5556b903f19c9de4
    resource: repo://ringstream/rtcpclock_test.go
  - id: openwiki-source-8e954d875fdc42e745118514
    resource: repo://ringstream/safe_test.go
  - id: openwiki-source-297f4117e93d54b35fe4c37e
    resource: repo://ringstream/server_test.go
  - id: openwiki-source-c021649b6c5c3e4e133b19eb
    resource: repo://ringstream/session_defaults_test.go
  - id: openwiki-source-ea7c7a85a6fe1045c61ab17c
    resource: repo://ringstream/session_env_test.go
  - id: openwiki-source-7e64b088cd769b73918ec59c
    resource: repo://scripts/update2branch.sh
  - id: openwiki-source-7506cf169403f6f6261813f9
    resource: repo://test/local-compatibility.test.js
  - id: openwiki-source-65f22d4bce87c00e74b34f32
    resource: repo://test/login-persistence.test.js
  - id: openwiki-source-a5f4772c3f4578cdc31f2c2c
    resource: repo://test/media-environment.test.js
  - id: openwiki-source-300433733c84e3188776212a
    resource: repo://test/mqtt-device-state.test.js
  - id: openwiki-source-ac683ec75e0b5b0ff5719368
    resource: repo://test/recording-discovery.test.js
  - id: openwiki-source-94f8a12c616f6c027550f815
    resource: repo://test/runtime-dependencies.test.js
  - id: openwiki-source-1dcaf033255c099b62bbe385
    resource: repo://test/web-template.browser.test.js
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# Deployment and Verification Model

Ring-MQTT ships as a container image with s6 supervision and as a host installation with a systemd unit. Both launch the root `ring-mqtt.js` entry point. Deployment mode and environment variables select configuration locations and default behavior; OpenWiki/application source is not modified by deployment assets.

## Container image and s6 startup

The multi-stage `Dockerfile` builds the Go `ringstream` binary in a pinned Go builder stage for each `TARGETARCH`, then copies the repository into `/app/ring-mqtt` on a pinned Node 24 Alpine runtime and installs that binary at `/app/ring-mqtt/ringstream/ringstream`. Runtime packages include FFmpeg, git, curl, jq, bash, tar, xz, and tzdata. The image verifies SHA-256 checksums for the pinned s6-overlay release, clones bashio at a pinned commit and validates its HEAD, copies `init/s6/*` into `/etc` (fix-attrs, cont-init.d, services.d), removes the source `init` tree, installs production npm dependencies with `npm ci --omit=dev`, creates `/data`, exposes ports `8554/tcp` (RTSP) and `55123/tcp` (web sign-in), and sets `/init` as entrypoint.

s6 startup proceeds in three hooks:

1. **cont-init** (`init/s6/cont-init.d/ring-mqtt.sh`): detects Home Assistant add-on mode by the presence of `HASSIO_TOKEN`; in add-on mode reads the configured `branch` through bashio. It prints the startup banner and, when `BRANCH` is `latest` or `dev`, runs `scripts/update2branch.sh`.
2. **service run** (`init/s6/services.d/ring-mqtt/run`): in add-on mode requires `mqtt_url`, sets `RUNMODE=addon`, exports `BRANCH`/`DEBUG` from bashio config, parses the MQTT URL with Node, and resolves discovery placeholders (`auto_username`, `auto_password`, `auto_hostname`). If the Home Assistant MQTT service is not yet registered it loops every 30 seconds, occasionally inspecting or restarting the Mosquitto add-on, then exports `HAMQTTHOST/PORT/USER/PASS` and streaming host variables `HAHOSTNAME`/`ADDONHOSTNAME`. In Docker mode it sets `RUNMODE=docker`, defaults `BRANCH=builtin` and `DEBUG=ring-*` when unset. It changes into `/app/ring-mqtt-${BRANCH}` for `latest`/`dev` (otherwise `/app/ring-mqtt`) and `exec`s `./ring-mqtt.js`.
3. **service finish**: halts the s6 supervision tree if the service exits with a status other than `0` or `256`.

### Branch override

For `latest` or `dev`, `scripts/update2branch.sh` clones the upstream branch into `/app/ring-mqtt-${BRANCH}` (or reuses an existing checkout), installs npm dependencies there, and ensures the Go helper matches the checked-out source. If the source `ringstream` directory matches the shipped one (ignoring the binary itself), it copies the prebuilt helper; otherwise it installs Go temporarily, builds the helper with `CGO_ENABLED=0`, and falls back to the shipped binary if the build fails. It then copies the branch's `services.d/ring-mqtt/run` into `/etc/services.d/ring-mqtt/run`.

## systemd host deployment

`init/systemd/ring-mqtt.service` starts `/usr/bin/node /opt/ring-mqtt/ring-mqtt.js` from `/opt/ring-mqtt` after `network.target`, runs as `root`, sets a restricted `PATH`, `NODE_ENV=production`, and `DEBUG=ring-mqtt`, writes stdout and stderr to `/var/log/ring-mqtt.log`, and restarts the process always. A host install therefore needs Node 24, production dependencies, and a matching `ringstream` helper built per `ringstream/README.md` with system FFmpeg on `PATH`.

## Runtime environment interface

`lib/config.js` defaults `RUNMODE` to `standard`. Mode-specific config files are `/data/config.json` for Docker, `/data/options.json` for add-on mode, and the repository `config.json` or `RINGMQTT_CONFIG`-named file for standard mode. In add-on mode, `configureMqtt(true)` resolves `auto_*` MQTT URL placeholders from the `HAMQTT*` environment variables (deleting `HAMQTTUSER`/`HAMQTTPASS` from the environment afterward and avoiding logging discovered credentials), selects secure defaults for missing ports, and rewrites the URL with credentials separated into broker options. Other runtime-sensitive variables include `DEBUG`, `HASSIO_TOKEN`, `HAHOSTNAME`, `ADDONHOSTNAME`, `RING_RTSP_USER`/`RING_RTSP_PASS`, and `RINGMQTT_CONFIG`.

## Verification model

Repository verification is split into Node/tooling and Go jobs in `.github/workflows/ci.yml`:

- **Node checks** run on Ubuntu 24.04 with Node 24: `npm ci`, FFmpeg installation, `npx eslint .`, Chrome setup for the browser test (wrapping Chrome with `--no-sandbox` and setting `CHROME_BIN`), then `node --test`. `package.json` exposes the same test command as `npm test` and `npm start` for the runtime entrypoint. `eslint.config.js` applies the recommended JavaScript rules with Node globals and disables only `no-prototype-builtins`.
- **Go checks** run in `ringstream/` using the module's Go version: formatting gate `test -z "$(gofmt -l .)"`, `go vet ./...`, and race-enabled `go test -race -count=1 ./...`.
- **Workflow lint** runs pinned `actionlint` over workflow files.

The test suite is behavior-focused rather than a broad integration run of live Ring services. Node tests cover login persistence and same-account reauthentication, ingress/2FA security, MQTT TLS and credential handling, device discovery/state/command behavior (including disarm-code redaction), camera recording selection and stale-response handling, web UI behavior in a browser, local compatibility assumptions, and FFmpeg codec availability. Go tests sit beside the packages they exercise and cover control-socket activation/errors, RTSP reader/publisher boundaries and pinning, event playback publishing, parameter-set collection, adaptive reorder/NACK recovery, keyframe resync/PLI, NTP/RTP clock alignment, session defaults, environment overrides, and panic-safety helpers.
