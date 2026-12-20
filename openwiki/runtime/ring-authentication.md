---
type: workflow
title: Ring Authentication and Web Sign-In
description: Ring SDK client initialization, profile verification, refresh-token rotation and outage recovery, same-account reauthentication, the web sign-in/2FA flow, ingress security, and startup behavior when tokens are missing or rejected.
tags: [authentication, ring-api, oauth, web-ui, 2fa, security]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-20T07:47:39.358Z
sources:
  - id: openwiki-source-429570d6d310c4363c1b9ae1
    resource: repo://lib/main.js
  - id: openwiki-source-914fc29b370134d82cf1291b
    resource: repo://lib/ring-client/api.js
  - id: openwiki-source-a7f346b181ff2d5bfeb9b2b2
    resource: repo://lib/ring-client/rest-client.js
  - id: openwiki-source-a94ae4ea912c0e93c0f8f07d
    resource: repo://lib/ring.js
  - id: openwiki-source-9fe1b1d018035e7712717559
    resource: repo://lib/web-service.js
  - id: openwiki-source-6f9790f24b6bbdaed3c4018e
    resource: repo://lib/web-template.js
  - id: openwiki-source-7506cf169403f6f6261813f9
    resource: repo://test/local-compatibility.test.js
  - id: openwiki-source-65f22d4bce87c00e74b34f32
    resource: repo://test/login-persistence.test.js
  - id: openwiki-source-1dcaf033255c099b62bbe385
    resource: repo://test/web-template.browser.test.js
generated: { by: "opencode", at: "2026-12-20T07:47:39.358Z" }
---

# Ring Authentication and Web Sign-In

Authentication has three cooperating parts: the bundled `lib/ring-client/` SDK handles Ring OAuth/refresh-token exchange and profile requests; `lib/ring.js` verifies logins, rotates persisted tokens, and reauthenticates the same account without replacing the live client referenced by adapters; and `lib/web-service.js` plus `lib/web-template.js` provide the browser sign-in/2FA flow that hands a refresh token back to `ring.init(state, token)`.

## Ring client and token format

`RingRestClient` parses the stored token via `parseAuthConfig` (supporting wrapped and legacy formats) and derives the hardware ID from the token's `hid` or from `systemId`. Refresh uses OAuth `grant_type=refresh_token` with `rt` and the `hardware_id` header. `updateTokens()` rewrites the base64 JSON auth config with the new refresh token (`rt`) and hardware ID, updates `refreshToken`, and emits `onRefreshTokenUpdated`. `getAuth()` first tries refresh-with-token when an `rt` exists, and on refusal clears credentials and falls back to email/password PKCE authentication (with 2FA prompt handling); without credentials it throws a refresh-token guidance error. `RingApi` exposes `onRefreshTokenUpdated` and `getProfile()` calls the client profile endpoint.

## Startup and initial connection

`lib/main.js` waits for configuration, initializes state if needed, and in add-on mode always starts the web service. If no `ring_token` exists, it calls `handleNoToken()`: add-on mode directs the user to the add-on Web UI, while other modes start the web service on port `55123` and log its URL. With a token, it waits until `isOnline()` succeeds (checking every 10 seconds), then calls `ring.init(state)`.

`ring.init(state, generatedToken)` allows only one connection attempt at a time and enforces a 30-second profile-verification deadline:

- **New client:** constructs `RingApi` with the refresh token (generated, in-memory rotated, or saved), `systemId`, a display name of `ring-mqtt[-addon]-<last 5 of systemId>`, 20-second camera/mode status polling when those features are enabled, and configured `locationIds` when provided. It races `getProfile()` against the deadline, requires a safe-integer profile ID, keeps the SDK's rotated refresh token in memory even if disk persistence fails, persists it through `state.updateToken()` when changed, records `accountId`, and wires the live client's `getAuth` and `onRefreshTokenUpdated` subscriptions to track active refreshes and save rotations.
- **Existing client:** when a new token is supplied, uses same-account reauthentication described below.

Successful initialization emits `ring_api_state: connected`; a failed first connection emits `disconnected`. `StateWriteError` during a user-submitted login is rethrown so the web response can report storage failure (503); during background use it is logged. Ring profile verification failures log a concise message and return `false` without adopting the submitted login.

If `ring.init` fails at startup, `main.attemptRingConnection()` logs that the saved token failed, starts the web service, waits 60 seconds, and retries initialization if no client was established. The web service closes itself whenever `ring_api_state: connected` fires outside add-on mode.

## Token rotation, reauthentication, and outage recovery

The bundled auth config embeds both the refresh token and hardware ID. Keeping the live `RingApi` client means existing location/device objects and subscriptions remain valid when credentials change.

`reauthenticate(state, refreshToken, deadline)` creates a candidate `RingApi` with the existing client's options and the submitted refresh token, verifies its profile before the deadline, and rejects if `profile.id !== accountId` (“Ring account changes require a fresh setup”). It then waits for all in-flight `getAuth` promises (tracked in `activeAuth`) to settle so an older refresh cannot overwrite newer credentials, adopts the candidate's rotated token/auth config/hardware ID into the existing client's `restClient`, and awaits `state.updateToken()` before reporting success. A failed reauthentication leaves the existing connection visible and usable.

A 60-second interval detects the case where the SDK has dropped its `refreshToken` after an OAuth failure (typically a Ring service outage) with no active auth/connection in progress, and restores the latest stored token into the live `restClient` without replacing the client object. Focused tests cover token rotation with hardware IDs, outage recovery, old-refresh race protection, and failed reauthentication preserving the live connection.

## Web sign-in and 2FA service

`WebService` serves a no-store HTML page and JSON endpoints on port `55123` (listening address unchanged; add-on deployments are expected to use ingress). Routes are:

- `GET /get-state` returns `{ connected, displayName }`.
- `POST /submit-account` accepts `email`/`password`, creates a `RingRestClient`, calls `getCurrentAuth()`, and on success hands `token.refresh_token` to `acceptToken` (wired to `ring.init(state, token)`). If the client reports `using2fa`, it stores an in-memory attempt with a UUID, a five-minute timeout, owner (ingress user), and a prompt trimmed to 120 characters (falling back to a generic prompt), then returns `{ requires2fa, attempt, prompt }`.
- `POST /submit-code` accepts `attempt` and a six-digit `code`, requires the attempt to be awaiting a code and belong to the same ingress user, calls `restClient.getAuth(code)`, clears the attempt, and passes the token to `acceptToken`.

`acceptToken` returning false yields HTTP 409 (“could not be verified; start sign-in again with the same account”); a thrown `StateWriteError` yields 503 with its storage message; success returns `{ success: true }`. Attempts expire after five minutes and are cleaned up; attempt state is held only in memory, bounded to 16 concurrent attempts, and per-owner login requests are limited to 10 per five-minute window (global tracking map capped at 256 owners), returning 429. Endpoints accept only bounded (`8kb`) URL-encoded or JSON bodies.

### Security boundaries

- In add-on mode every request must originate from Home Assistant Supervisor's trusted proxy address (`172.30.32.2` or IPv4-mapped `::ffff:172.30.32.2`), carry a 32-hex-character `X-Remote-User-Id`, and include `system-admin` in `X-Remote-User-Groups`; otherwise the middleware returns 403. This prevents LAN clients from using the unauthenticated sign-in endpoints in add-on mode.
- Every POST must include header `X-Ring-Mqtt-Login: 1`, blocking simple cross-site form submissions; all responses set `Cache-Control: no-store`.
- 2FA attempts are bound to the ingress owner and exact attempt ID, codes must be six digits, and cleanup clears SDK timers.
- The browser page renders the 2FA prompt with `textContent` (no `innerHTML`), guards against overlapping account submissions so only one request is in flight, clears the password field after submission, and shows the reauthentication message/form based on `connected` state and session storage.

The browser test exercises overlapping submission suppression, retries, back navigation, and a successful sign-in flow; Node tests cover ingress admin checks, rate limiting/expiry, independent 2FA attempts with delayed adoption rejection (409), and prompt text rendering.

## Reauthentication in the UI

The main sign-in page (`lib/web-template.js`) starts in a connected state by showing a notice that reauthentication should use the same Ring account and a button to reveal the login form. Starting reauthentication sets a session flag; after submission the same `/submit-account` and `/submit-code` endpoints run `ring.reauthenticate` through `acceptToken`. Because `ring.reauthenticate` verifies the profile ID matches the existing account, credentials for a different Ring account are rejected without disturbing the active connection. In standard deploy mode, the web server stops once Ring connects; add-on mode keeps it available for later forced reauthentication.
