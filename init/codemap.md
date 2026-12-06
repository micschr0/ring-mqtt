# init/

## Responsibility

Provides deployment-specific startup and supervision definitions. Both deployment paths launch [`ring-mqtt.js`](../ring-mqtt.js).

## Design

- [`s6/`](#s6-container-startup) runs the container startup hooks and supervises the application.
- [systemd/](systemd/codemap.md) contains the systemd service unit for a host installation.

## s6 container startup

1. [`cont-init.d/ring-mqtt.sh`](s6/cont-init.d/ring-mqtt.sh) detects Home Assistant add-on mode via `HASSIO_TOKEN` and prints the startup banner. It invokes [`update2branch.sh`](../scripts/update2branch.sh) for an explicit `latest` or `dev` branch; the updater can replace the installed service `run` hook.
2. [`services.d/ring-mqtt/run`](s6/services.d/ring-mqtt/run) sets `RUNMODE`. In add-on mode it reads bashio options and resolves Home Assistant MQTT service details when the configured URL uses auto-discovery values. In Docker mode it defaults to the bundled app and `DEBUG=ring-*` unless overridden. It selects the app directory and execs `ring-mqtt.js`.
3. [`services.d/ring-mqtt/finish`](s6/services.d/ring-mqtt/finish) halts the supervision tree on service exit statuses other than `0` and `256`.

## Integration

The [Dockerfile](../Dockerfile) copies the s6 tree into `/etc` and uses `/init` as its entry point. Keep documentation for `init/s6/` in this map: s6 attempts to execute every file copied into `/etc/cont-init.d`. The [bootstrap CLI](../init-ring-mqtt.js) uses the presence of the installed init hook to select container data paths.
