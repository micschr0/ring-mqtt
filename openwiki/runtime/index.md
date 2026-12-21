# Files

- [Configuration, Private State, and Bootstrap](configuration-and-state.md) - How Ring-MQTT selects and loads configuration per runtime mode, validates and separates MQTT/TLS settings, persists private state with serialized atomic writes, and bootstraps credentials via init-ring-mqtt.
- [MQTT Bridge and Device Lifecycle](mqtt-and-device-lifecycle.md) - How the shared event bus connects Ring discovery, MQTT client lifecycle, Home Assistant status, device publishing/availability, command routing, stale-topic cleanup, and shutdown.
- [Ring Authentication and Web Sign-In](ring-authentication.md) - Ring SDK client initialization, profile verification, refresh-token rotation and outage recovery, same-account reauthentication, the web sign-in/2FA flow, ingress security, and startup behavior when tokens are missing or rejected.
