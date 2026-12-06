# devices/

## Responsibility

Adapt Ring devices and location modes into Home Assistant MQTT entities. The adapters define capabilities and translate Ring updates, diagnostics, and commands; the camera adapter also produces snapshots and live or recorded streams.

## Design

- [`RingDevice`](base-ring-device.js) owns device identity, the `entity` definitions, discovery, topic generation, availability, periodic diagnostics, and access to saved device state.
- [`RingPolledDevice`](base-polled-device.js) tracks availability by resetting a heartbeat on `device.onData`; its adapters are [`Camera`](camera.js), [`Chime`](chime.js), the [intercom](intercom.js) (default class `Lock`, imported as `Intercom`), and [`ModesPanel`](modes-panel.js), which wraps a synthetic location-mode device.
- [`RingSocketDevice`](base-socket-device.js) gates discovery on the location's hub connection and handles common diagnostics such as battery, tamper, and wireless signal. Its adapters cover alarm devices (e.g. [`SecurityPanel`](security-panel.js), [`BinarySensor`](binary-sensor.js), and [`Keypad`](keypad.js)), lighting ([`Beam`](beam.js), [`BeamOutdoorPlug`](beam-outdoor-plug.js)), and accessories such as [`Lock`](lock.js) and [`Thermostat`](thermostat.js). The outdoor plug and thermostat consume child-device updates as part of their own entities.

## Flow

1. [`RingMqtt.getDevice()`](../lib/ring.js) chooses an adapter and passes the Ring API device plus relevant relationships or event history. `RingMqtt.publishDevices()` calls each adapter's `publish()`.
2. `RingDevice.publishDiscovery()` generates `homeassistant/<component>/<locationId>/<deviceId>_<entity>/config` messages. On first publication it stores generated topics and subscribes to commands; adapters publish availability and state under `<ring_topic>/<locationId>/<category>/<deviceId>`.
3. Ring `device.onData` updates invoke `publishState(data)` while online. MQTT commands travel through `utils.event` to the adapter's `processCommand()`, which dispatches to Ring API methods or updates local settings. Camera `processNotification()` separately handles doorbell and motion push events and can trigger snapshots.

## Integration

- [`lib/ring.js`](../lib/ring.js) handles enumeration and hub connection changes. [`lib/mqtt.js`](../lib/mqtt.js) bridges the shared event bus to the external broker and the loopback IPC broker; [`lib/state.js`](../lib/state.js) persists device settings such as camera snapshot mode.
- [`lib/go2rtc.js`](../lib/go2rtc.js) configures live and event streams that use [`start-stream.sh`](../scripts/start-stream.sh) to send on-demand commands over IPC. `Camera.startLiveStream()` requests a Ring signaling ticket and starts [`camera-livestream.js`](camera-livestream.js), a worker that uses [`WebrtcConnection`](../lib/streaming/webrtc-connection.js) and [`StreamingSession`](../lib/streaming/streaming-session.js) to publish RTSP. `Camera.updateEventStreamUrl()` resolves the selected recording; `Camera.startEventStream()` sends it to go2rtc with FFmpeg.
