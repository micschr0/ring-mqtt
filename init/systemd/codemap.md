# init/systemd/

## Responsibility

Provides the systemd unit for running ring-mqtt as a host service.

## Design

[`ring-mqtt.service`](ring-mqtt.service) runs Node as root, sets a production environment and `DEBUG=ring-mqtt`, and writes stdout and stderr to `/var/log/ring-mqtt.log`. It expects the application in `/opt/ring-mqtt`.

## Flow

The unit orders startup after `network.target`, starts `/usr/bin/node /opt/ring-mqtt/ring-mqtt.js` from the application directory, and always restarts the process when it exits. Its install target is `multi-user.target`.

## Integration

The unit launches the root [`ring-mqtt.js`](../../ring-mqtt.js) entry point. The separate [`init/s6/`](../s6/) configuration serves the container's s6 supervision setup.
