# OpenWiki instructions

This repository is the fork preview of Ring-MQTT 6. It bridges one Ring account's devices to MQTT and Home Assistant, and starts a Go `ringstream` helper for live and recorded camera media. Document the current code and tests as they are; do not treat historical migration notes as current requirements.

Audience: coding agents and maintainers who need to understand, change, or operate the system safely.

## Scope and priorities

- Cover the main runtime and cross-system flows: the Node runtime (configuration, private state, Ring sign-in, MQTT discovery and commands, web sign-in, ringstream supervision), the device adapters and Home Assistant entity model, camera live/recorded media flow, the Go `ringstream` helper and its control protocol, container/systemd startup, and the verification model.
- Prefer a small, high-signal wiki: quickstart plus roughly 6-8 focused pages. Organize pages around owned systems and workflows, not one page per source directory or file. Merge related topics when that keeps navigation clear.
- Ground factual claims in current source and tests with precise file line ranges. Use the repository's `codemap.md` files as navigation hints, then verify important details against the code and tests.
- Keep pages concise and useful: explain responsibilities, data and control flow, state ownership, failure behavior, security and privacy boundaries, configuration effects, and extension seams. Add a Mermaid diagram only where it makes a flow clearer. Avoid file-by-file inventories, changelog history, dependency lockfile detail, and copying README text.
- Write in English, matching the repository documentation and `AGENTS.md`.
- Do not modify application source, tests, existing docs, package manifests, lockfiles, or workflows while generating the wiki.
