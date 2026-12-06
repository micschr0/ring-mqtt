# lib/streaming/

## Responsibility

Receive Ring camera live video and audio over WebRTC and feed it to FFmpeg for publication.

## Design

- [`WebrtcConnection`](webrtc-connection.js) handles Ring's ticket-authenticated WebSocket signaling, session activation and keepalive.
- [`WeriftPeerConnection`](peer-connection.js) wraps `werift` for SDP, ICE and RTP. It offers H.264 with RTX and Opus/PCMU, exposes RTP and connection state through RxJS, and sends RTCP picture-loss indications to request keyframes.
- [`StreamingSession`](streaming-session.js) bridges RTP to FFmpeg using UDP splitters from `@homebridge/camera-utils`. All three classes use [`Subscribed`](subscribed.js) to track and release subscriptions.

## Flow

1. When the WebSocket opens, `WebrtcConnection` sends a `live_view` offer, exchanges ICE candidates, applies Ring's SDP answer and activates the session. It sends a session ping every five seconds.
2. `StreamingSession` waits for the SDP answer (or call end), detects Opus, rewrites the media ports to reserved local ports and writes the SDP to FFmpeg's stdin. It forwards serialized audio and video RTP to those ports and requests a keyframe.
3. Explicit stop, connection closure or failure, or FFmpeg exit or error ends the session and tears down the WebSocket, peer, RTP splitters and FFmpeg.

## Integration

[`devices/camera.js`](../../devices/camera.js) starts the [`camera-livestream.js`](../../devices/camera-livestream.js) worker. The worker constructs the connection and session, supplies FFmpeg's RTSP-over-TCP publish URL and codec arguments, and reports stream state and logs to the parent thread.
