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

# Tirion reads the home folder from /etc/passwd, not from $HOME, so the uid the
# container runs as needs an entry there.
ARG SANDBOX_UID=65534
ARG SANDBOX_GID=65534
RUN set -e; \
    for id in "$SANDBOX_UID" "$SANDBOX_GID"; do \
      case "$id" in \
        ''|*[!0-9]*) echo "SANDBOX_UID and SANDBOX_GID must be digits only" >&2; exit 1 ;; \
      esac; \
    done; \
    if [ "$SANDBOX_UID" -eq 0 ]; then echo "SANDBOX_UID must not be 0" >&2; exit 1; fi; \
    awk -F: -v uid="$SANDBOX_UID" '$3 != uid' /etc/passwd > /tmp/passwd; \
    cat /tmp/passwd > /etc/passwd; \
    rm /tmp/passwd; \
    echo "brownout:x:${SANDBOX_UID}:${SANDBOX_GID}:brownout:/home/brownout:/bin/sh" >> /etc/passwd; \
    mkdir -p /home/brownout; \
    chown "${SANDBOX_UID}:${SANDBOX_GID}" /home/brownout; \
    chmod 0700 /home/brownout

# Starts Tirion and reports on the run; root owns it, like the guard.
COPY --chown=root:root run-agent.cjs /usr/local/lib/brownout/run-agent.cjs

# The `npm` command is a guard that checks the arguments and then runs the real npm, which stays
# where the base image put it. Root owns the guard, so the sandbox user cannot change it.
COPY --chown=root:root npm-guard.cjs /usr/local/lib/brownout/npm-guard.cjs
RUN set -e; \
    test -f /usr/local/lib/node_modules/npm/bin/npm-cli.js; \
    chmod 0755 /usr/local/lib/brownout /usr/local/lib/brownout/npm-guard.cjs /usr/local/lib/brownout/run-agent.cjs; \
    ln -sf /usr/local/lib/brownout/npm-guard.cjs /usr/local/bin/npm

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

USER 65534
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
