# Ring-MQTT 6: local trunk candidate

> **Historical handoff (2026-12-06).** The v6 integration was merged to `main` in `406f924`; `feat/v6-main-trunk` no longer exists. The branch and refs below are a snapshot from that date, not the current state.

The candidate is on `feat/v6-main-trunk`. `main` remains at its published version. No branch, package, release, add-on pin or installation needs to change to review this work.

## What was merged

`406f924` has two parents: fork main `f37a6b0a9e6d53f8119722ea1360bc9e8be10162` and dev `593a65025f6e30a1a5762e6f904c6305a1a422fb`. Their common ancestor is `d28fdbd56a850d57cce2fdf43a438033e78f1e6b`. Verify each parent with `git merge-base --is-ancestor <parent> HEAD`.

The 18 conflicted paths were resolved as follows:

- The four alarm and sensor adapters use the bundled v6 Ring client. The bootstrap CLI, web service, Ring connection and state store keep the fork's login and atomic credential handling; v6 discovery topics survive writes and restarts.
- The camera uses v6 event history, pagination and ringstream. Selection changes invalidate earlier recording requests. MQTT uses the fork's TLS options and v6 retained discovery, ordinary states and deletion messages. Sensitive camera payloads are transient.
- The Dockerfile and npm manifests use the v6 client and Go helper, with system FFmpeg; the test MQTT broker is development-only. The obsolete go2rtc supervisor, two JS streaming modules and shell launcher follow the v6 deletions; their patch-specific Git attributes are unnecessary.
- The release workflow's first job is restricted to the upstream repository. The publishing job depends on its output, so neither a fork push nor a manual fork run can publish. `actionlint .github/workflows/release.yml` passed.

## Consumers and refs checked on 2026-12-06

| Consumer or ref | Current source | Consequence for migration |
|---|---|---|
| Fork `HEAD` / `main` | `f37a6b0`; fork `dev` is `593a650`, `amd64-preview` is `3dc47ee` | Recheck remote refs immediately before any separately approved fast-forward. Retain the old SHA for rollback. |
| Upstream | `main` is `59aab41`; `dev` is `593a650` | `BRANCH=dev` clones **upstream** and runs its updater. `latest` also leaves the fork. Use the bundled app (`builtin`) for candidate testing. |
| Published AMD64 preview, `micschr0/ring-mqtt-ha-app-test` | Add-on repo `efd9045`, version `2026.12.7`, slug `ring_mqtt_test`, fork archive `f37a6b0` | Its recipe builds go2rtc and packages the v5 stream scripts. Changing only its source pin will fail. A future packaging change must build ringstream, retain system FFmpeg and keep the add-on identity. |
| Local `ring-mqtt-ha-app-greenfield` | Committed pin `216956c`; dirty checkout pins `ef14c45` | Preserve both the working tree and its archive. Neither is the published preview. |
| Local `ring-mqtt-ha-app` / `ring-mqtt-ha-app-source` | v5.9.3 image digest `sha256:4a4e0db460d7023aa5851ff25491401fd23b2fd153b7269af481f0953cd6f00a`; dev source `593a650` | These package distinct stable and dev paths. The source checkout is untracked. Do not infer a production pin from either checkout. |

The fork's main working directory is occupied by `fix/rtsp-mqtt-credentials` with untracked work. `fix/greenfield-amd64` and `fix/rtsp-mqtt-stream-source` have clean, separate worktrees. The local `main` ref was behind `origin/main` at inspection. None of these worktrees should be reset, switched or removed for the transition.

## Acceptance and rollback

1. **Local automated checks:** Node 24, `npm ci`, `CHROME_BIN=<chrome> npm test`, `npx eslint .`, and `go test -race -count=1 ./...` plus `go vet ./...` from `ringstream/`. The recording suite passes unchanged on both sides of `15fe19b`. The RTSP tests need a local non-loopback IPv4 interface. Their data and credentials are synthetic.
2. **AMD64 image — blocked:** `docker buildx build --check --platform linux/amd64 .` passed. The local Docker VFS store ran out of space while extracting the Go builder layer. A successful build, normal s6 startup, embedded ringstream, codec and login-page checks **inside that image** are outstanding.
3. **Supervisor — blocked:** no real acceptance installation was supplied. Test a fresh installation and an upgrade from the installed preview using the same repository identity and slug. Back up the add-on before the upgrade. Compare options, private state, selected recording, device settings and entity unique IDs before and after restart.
4. **Ring and media — blocked:** on the test installation, verify Ring login and 2FA, token refresh, and actual motion/doorbell events. Play live and recorded audio and video in the intended clients. Record the candidate SHA, image digest, device model, codec, client and observed result without including credentials or recording URLs. Synthetic playback does not establish these results.
5. **Cutover:** only after these gates pass, compare remote tips and review the exact candidate. Keep `main` as the only long-lived fork development branch; use short-lived task branches. Publication, add-on changes and branch deletion each require separate scoped approval.

For rollback, stop the candidate, restore the previous pinned image and the backup under the same add-on identity. Follow the [retained-topic cleanup instructions](../README.md#installation-and-configuration); check discovery and entity availability after restart. A backup may contain a refresh token that Ring has since rotated: if Ring rejects it, reauthenticate the same account. Rollback does not require force-pushing the fork or deleting `dev`.
