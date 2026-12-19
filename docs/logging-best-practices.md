# Logging for Ring-MQTT

## Recommendation

In normal operation, logs without debug should answer two questions: **Is the service ready? If not, what is missing, and what can I do about it?** Emit a few operational messages by default, and keep the existing `DEBUG` namespaces for targeted diagnostics. For now, this needs no new logger, no JSON output, and no user-configurable level.

| Level | Meaning in Ring-MQTT | Examples |
| --- | --- | --- |
| `INFO` | Important normal state change | Service starts, Ring authenticates, MQTT connects, device discovery finishes, connection recovers |
| `WARN` | Degraded operation; recovery is running or action is needed | MQTT connection lost, Ring login required |
| `ERROR` | An operation failed and impairs service | Invalid configuration, token state cannot be saved, streaming process cannot start |
| `DEBUG` | Details for targeted troubleshooting | Individual retry attempts, protocol flows without sensitive payloads |

[OpenTelemetry](https://opentelemetry.io/docs/specs/otel/logs/data-model/#field-severitynumber) standardizes the meaning of the severity ranges. It prescribes neither an `INFO` default nor this selection of events. The table is a recommendation for Ring-MQTT. Do not log each repeated retry in the standard log; log when the state begins and when it recovers. Do not treat “MQTT connected” as the same as “device discovery finished” or “all devices available.”

## Operations, compatibility, and privacy

- **Use process streams, not separate log files.** Node writes `console.info` to stdout and `console.warn`/`console.error` to stderr. This is stream routing, not level filtering. Docker collects container streams according to the logging driver; rotation and retention belong to the runtime. Home Assistant provides a Supervisor log view; the app configuration reference defines no general app log level. systemd can route service streams to the journal, but the **bundled** unit currently writes them to a file. Changing that unit would be a separate step. Sources: [Node.js Console](https://nodejs.org/api/console.html), [Docker logging](https://docs.docker.com/engine/logging/), [Home Assistant app configuration](https://contributors.home-assistant.io/apps/reference/configuration/), [systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html).
- **Keep `DEBUG` opt-in and scoped.** [`debug`](https://github.com/debug-js/debug#readme) filters by namespace, not by severity. Under Docker, the [s6 start script](../init/s6/services.d/ring-mqtt/run) sets `ring-*` when `DEBUG` is unset; in the app it reads the `debug` option. The [systemd unit](../init/systemd/ring-mqtt.service) sets `ring-mqtt`. To keep the default quiet, review the bundled defaults together, but continue to respect explicit settings. Do not log higher-severity events twice.
- **Write actionable, safe messages.** Name the component, the event, and any next step. Never log tokens, passwords, URLs with credentials, or raw MQTT or Ring payloads, even in debug mode. Bound external values and neutralize line breaks; do not log complete error objects unchecked. Source: [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

## What a later implementation should prove

1. Without debug, a successful start, a missing login, and invalid configuration are distinguishable. A service without cameras needs no streaming-ready message.
2. During broker failure and reconnection, the warning and recovery are visible, with no message per retry. Warnings and errors remain visible when `DEBUG` is empty.
3. An explicit namespace enables only the intended diagnostic details. Test values with tokens, credentials, and line breaks do not reach the log unfiltered.
4. The messages are readable at the output target in Docker, the Home Assistant app, and the bundled systemd configuration.
