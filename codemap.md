# Ring-MQTT repository map

## Responsibility

Expose Ring security devices and cameras through MQTT, including Home Assistant discovery. Publish live and recorded camera media through go2rtc over RTSP.

## Entry points and configuration

- [`ring-mqtt.js`](ring-mqtt.js) is the runtime entry point. It imports [`lib/main.js`](lib/main.js), which coordinates configuration, persisted state, Ring sign-in, and startup.
- [`init-ring-mqtt.js`](init-ring-mqtt.js) is the interactive bootstrap CLI for Ring credentials and 2FA. It saves the refresh token to the state file and can create a missing config file.
- [`config.json`](config.json) is the standard-mode defaults file; [`lib/config.js`](lib/config.js) picks the effective file. Docker reads `/data/config.json`; add-on mode reads `/data/options.json`.
- [`package.json`](package.json) defines the application entry point, scripts, and dependency declarations. [`eslint.config.js`](eslint.config.js) configures linting.
- [`Dockerfile`](Dockerfile) builds the custom go2rtc binary and installs the s6 container hooks. [`.dockerignore`](.dockerignore) excludes local items such as `node_modules` and `config.json` from its build context.

## Data flow

1. Startup loads config and state, then authenticates to Ring using the saved token or offers web sign-in.
2. Ring authentication starts MQTT. When the broker connects, the runtime discovers Ring devices or republishes known locations. Device adapters publish discovery, state, and availability; commands flow back from broker topics to adapters.
3. go2rtc starts on-demand camera streams through a separate loopback MQTT broker. A worker bridges live Ring WebRTC to FFmpeg; the camera adapter uses FFmpeg for recordings. Both paths publish media back to go2rtc.

## Repository Directory Map

| Directory | Responsibility |
| --- | --- |
| [`devices/`](devices/codemap.md) | Ring device and location-mode adapters for discovery, state, and commands. |
| [`lib/`](lib/codemap.md) | Runtime orchestration, state, Ring and MQTT connections, sign-in web UI, and go2rtc supervision. |
| [`lib/streaming/`](lib/streaming/codemap.md) | Live Ring WebRTC signaling and RTP forwarding to FFmpeg. |
| [`scripts/`](scripts/codemap.md) | go2rtc build, on-demand stream control, and optional container branch override. |
| [`init/`](init/codemap.md) | Container and host startup and supervision. |
| [`init/s6/`](init/codemap.md#s6-container-startup) | s6 initialization and service lifecycle hooks, mapped in the parent directory. |
| [`init/systemd/`](init/systemd/codemap.md) | Host service unit for supervised execution. |
