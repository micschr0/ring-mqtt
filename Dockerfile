FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS gobuilder
ARG TARGETARCH
RUN --mount=type=bind,source=ringstream,target=/src \
    cd /src && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" \
    go build -trimpath -ldflags '-s -w' -o /out/ringstream .

FROM node:24.23.0-alpine3.25@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54

ENV LANG="C.UTF-8" \
    PS1="$(whoami)@$(hostname):$(pwd)$ " \
    S6_BEHAVIOUR_IF_STAGE2_FAILS=2 \
    S6_CMD_WAIT_FOR_SERVICES=1 \
    S6_CMD_WAIT_FOR_SERVICES_MAXTIME=0 \
    S6_SERVICES_GRACETIME=10000 \
    TERM="xterm-256color"

RUN --mount=type=bind,target=/src \
    --mount=type=bind,from=gobuilder,source=/out,target=/out \
    mkdir -p /app/ring-mqtt && cp -a /src/. /app/ring-mqtt/ && \
    cp /out/ringstream /app/ring-mqtt/ringstream/ringstream && \
    S6_VERSION="v3.2.3.2" && \
    BASHIO_COMMIT="9762129f92a3d8ce8fb2694641686cbd5e666d8d" && \
    APK_ARCH="$(apk --print-arch)" && \
    apk add --no-cache tar xz git bash curl jq ffmpeg tzdata && \
    case "$APK_ARCH" in \
        x86_64) arch_sha=e6befcc96a437a3831386ecfc51808c5d3e939dc5fe3c02ae9284599e8aa2408;; \
        aarch64) arch_sha=b17f17a82e7a515c682a91edaf2ffdabb73f891981b6c1fd712115693a2f8b4c;; \
        *) exit 1;; \
    esac && \
    for arch in noarch "$APK_ARCH"; do \
        sha="$arch_sha"; [ "$arch" != noarch ] || sha=5379750ed30a84bbd2e2dd74847ba6b5bd29cd0b2e3ea2ec58049b57eb2eda12; \
        curl -fsSL "https://github.com/just-containers/s6-overlay/releases/download/${S6_VERSION}/s6-overlay-${arch}.tar.xz" -o /tmp/s6.tar.xz && \
        echo "$sha  /tmp/s6.tar.xz" | sha256sum -c - && tar -Jxpf /tmp/s6.tar.xz -C / || exit 1; \
    done && \
    mkdir -p /etc/fix-attrs.d && \
    mkdir -p /etc/services.d && \
    cp -a /app/ring-mqtt/init/s6/* /etc/. && \
    chmod +x /etc/cont-init.d/*.sh && \
    chmod +x /etc/services.d/ring-mqtt/* && \
    rm -Rf /app/ring-mqtt/init && \
    rm -rf /app/ring-mqtt/bin && \
    git clone --quiet --depth 1 --branch v0.19.0 https://github.com/hassio-addons/bashio /tmp/bashio && \
    test "$(git -C /tmp/bashio rev-parse HEAD)" = "$BASHIO_COMMIT" && \
    mv /tmp/bashio/lib /usr/lib/bashio && \
    ln -s /usr/lib/bashio/bashio /usr/bin/bashio && \
    chmod +x /app/ring-mqtt/scripts/*.sh && \
    chmod +x /app/ring-mqtt/ringstream/ringstream && \
    mkdir /data && \
    chmod 777 /data /app /run && \
    cd /app/ring-mqtt && \
    chmod +x ring-mqtt.js && \
    chmod +x init-ring-mqtt.js && \
    npm ci --omit=dev && \
    rm -Rf /root/.npm && \
    rm -f -r /tmp/*
ENTRYPOINT [ "/init" ]

EXPOSE 8554/tcp
EXPOSE 55123/tcp

ARG BUILD_VERSION
ARG BUILD_DATE

LABEL \
    io.hass.name="Ring-MQTT with Video Streaming" \
    io.hass.description="Home Assistant Community Add-on for Ring Devices" \
    io.hass.type="addon" \
    io.hass.version=${BUILD_VERSION} \
    maintainer="Tom Sightler <tsightler@gmail.com>" \
    org.opencontainers.image.title="Ring-MQTT with Video Streaming" \
    org.opencontainers.image.description="Intergrate wtih Ring devices using MQTT/RTSP" \
    org.opencontainers.image.authors="Tom Sightler <tsightler@gmail.com> (and various other contributors)" \
    org.opencontainers.image.licenses="MIT" \
    org.opencontainers.image.source="https://github.com/tsightler/ring-mqtt" \
    org.opencontainers.image.documentation="https://github.com/tsightler/README.md" \
    org.opencontainers.image.created=${BUILD_DATE} \
    org.opencontainers.image.version=${BUILD_VERSION}
