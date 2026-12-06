# scripts/

## Responsibility

Build Ring-MQTT's RTSP server, connect on-demand RTSP requests to camera stream control, and support the optional s6 branch override.

## Design

- [build-go2rtc.sh](build-go2rtc.sh) downloads go2rtc `v1.10.0` through the Go module proxy with checksum verification, patches a temporary source copy, and builds the binary with CGO disabled. It installs the upstream notice alongside the binary as `go2rtc.LICENSE`.
- [go2rtc-main.go](go2rtc-main.go) initializes only the application, stream registry, RTSP, and exec packages. [go2rtc-rtsp.patch](go2rtc-rtsp.patch) restricts publishing to loopback, caps RTSP control bodies at 64 KiB, and adds a build marker to `-version`.
- [start-stream.sh](start-stream.sh) owns the per-camera/per-stream lock and start/stop commands; [monitor-stream.sh](monitor-stream.sh) watches status and cleans up the subscriber and matching FFmpeg process.

## Flow

1. A viewer requests a live or event stream. go2rtc starts `start-stream.sh` with the camera ID, stream type, MQTT topic prefix, and local RTSP publishing URL.
2. The launcher starts the monitor and publishes `ON-DEMAND <url>` to `/stream/command` or `/event_stream/command` under the camera topic. Ring-MQTT starts the producer, which publishes media back to go2rtc over loopback.
3. The monitor subscribes to the stream's `/attributes` topic, forwards logs over `/debug`, and cleans up if the stream fails or goes inactive. On teardown, the launcher sends `deactivate` status and `OFF`, stops the monitor, and removes the lock.

## Integration

- [lib/go2rtc.js](../lib/go2rtc.js) generates the `exec:` sources and only enables network playback when reader credentials and the custom build marker are present. The scripts use the loopback IPC broker in [lib/mqtt.js](../lib/mqtt.js) (`127.0.0.1:51883`); [devices/camera.js](../devices/camera.js) handles stream commands and publishes status.
- The [Dockerfile](../Dockerfile) builds and copies the custom binary and notice. Separately, the [s6 init hook](../init/s6/cont-init.d/ring-mqtt.sh) can call [update2branch.sh](update2branch.sh) for `latest` or `dev`. That script initializes a checkout under `/app`, installs its Node dependencies, and delegates to its updater. The checked-in post-update path replaces go2rtc with stock `v1.9.14` and updates the [s6 service runner](../init/s6/services.d/ring-mqtt/run); stock go2rtc does not pass the custom build check.
