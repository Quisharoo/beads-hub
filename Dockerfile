FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git jq openssl procps python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY hub/prepare-core.sh hub/core-linux-amd64.pin hub/core-memory-author.patch hub/deploy.sh hub/
COPY scripts/install-binary.sh scripts/
COPY scripts/contract/fetch.sh scripts/contract/
RUN bash scripts/contract/fetch.sh /opt/dibs --prebuilt

COPY hub/package.json hub/package-lock.json hub/
RUN npm ci --prefix hub --omit=dev --ignore-scripts
COPY hub/*.js hub/local.sh hub/dolt-root.sh hub/
COPY scripts/beads-attribution.py scripts/beads-read.py scripts/

# Docker seeds the named volume with this private directory on first use.
RUN install -d -o node -g node -m 700 /data/state \
    && ln -s /data/state/client/bdh /usr/local/bin/dibs
USER node
ENV HOME=/data/state/home
CMD ["bash", "hub/local.sh", "/data/state", "/opt/dibs/core/bd", "/opt/dibs/bd", "/opt/dibs/dolt"]
