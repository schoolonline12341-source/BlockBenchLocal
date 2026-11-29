# Pinned BlockBenchLocal Container (Blockbench 5.2.2 + 75-tool Base MCP + 59-tool Guide MCP)
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:99 \
    PORT=8080 \
    BB_BRIDGE_PORT=8188 \
    ELECTRON_DISABLE_UPDATER=1

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl python3 imagemagick \
      xvfb libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 xauth fuse3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . /app

# Verify pinned Blockbench 5.2.2 .deb by exact SHA-256 if building with network access for headless Electron mode
ARG INSTALL_DESKTOP_DEB=0
RUN if [ "$INSTALL_DESKTOP_DEB" = "1" ]; then \
      curl -fL "https://github.com/JannisX11/blockbench/releases/download/v5.2.2/Blockbench_5.2.2.deb" -o /tmp/bb.deb && \
      echo "76ea903a2d0086a112f177586efdeba9a1a87ea0218b2f1bbb4b2dc3ce177031  /tmp/bb.deb" | sha256sum -c - && \
      apt-get update && apt-get install -y /tmp/bb.deb && rm -f /tmp/bb.deb && rm -rf /var/lib/apt/lists/* ; \
    fi

EXPOSE 8080 8188 39741
ENTRYPOINT ["/app/scripts/entrypoint.sh"]
