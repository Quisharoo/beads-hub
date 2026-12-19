FROM node:22-alpine

WORKDIR /app

# Install only runtime hub dependencies (no Go, Dolt, Python, or systemd).
COPY package.json ./
COPY hub/package.json hub/package-lock.json ./hub/
RUN npm ci --prefix hub --omit=dev --ignore-scripts

COPY hub/ ./hub/

RUN addgroup -S dibs && adduser -S dibs -G dibs \
  && mkdir -p /data \
  && chown -R dibs:dibs /data /app

USER dibs

ENV DIBS_DATA_DIR=/data \
    DIBS_HOST=0.0.0.0 \
    DIBS_PORT=8080

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["node", "hub/dibs-cli.js"]
CMD ["serve"]
