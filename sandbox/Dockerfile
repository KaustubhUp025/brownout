ARG TIRION_VERSION=0.5.0.983
FROM node:22-bookworm-slim

ARG TIRION_VERSION
ARG TARGETARCH
ARG SKIP_TIRION=0

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    tar \
    && rm -rf /var/lib/apt/lists/*

RUN set -e && \
    if [ "$SKIP_TIRION" = "1" ]; then exit 0; fi && \
    MYARCH="${TARGETARCH:-$(dpkg --print-architecture)}" && \
    if [ "$MYARCH" = "amd64" ]; then TIRION_ARCH="x86_64"; \
    elif [ "$MYARCH" = "arm64" ]; then TIRION_ARCH="aarch64"; \
    else TIRION_ARCH="$MYARCH"; fi && \
    TAG="v${TIRION_VERSION}" && \
    ASSET="tirion-${TIRION_ARCH}-unknown-linux-musl.tar.gz" && \
    URL="https://github.com/tirioncode/tirion/releases/download/${TAG}/${ASSET}" && \
    curl -fsSL "${URL}" -o "/tmp/${ASSET}" && \
    curl -fsSL "${URL}.sha256" -o "/tmp/${ASSET}.sha256" && \
    cd /tmp && sha256sum -c "${ASSET}.sha256" && \
    tar -xzf "/tmp/${ASSET}" -C /usr/local/bin tirion && \
    chmod +x /usr/local/bin/tirion && \
    rm -rf /tmp/*

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

USER 65534
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
