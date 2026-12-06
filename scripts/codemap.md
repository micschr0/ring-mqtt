# scripts/

[`update2branch.sh`](update2branch.sh) implements the optional s6 branch override. With `BRANCH=builtin` (the default) the image runs the bundled app and helper. `latest` and `dev` clone **upstream** `tsightler/ring-mqtt` into `/app/ring-mqtt-${BRANCH}` and run that checkout's updater. The updater may reuse or rebuild ringstream and replace the service runner. Do not select these overrides to test the fork candidate. See the [startup map](../init/codemap.md).
