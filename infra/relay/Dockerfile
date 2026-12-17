FROM node:24-slim

WORKDIR /app

RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/client-runtime/package.json packages/client-runtime/package.json
COPY infra/relay/package.json infra/relay/package.json

RUN pnpm install --frozen-lockfile --filter t3code-relay...

COPY packages/contracts packages/contracts
COPY packages/shared packages/shared
COPY packages/client-runtime packages/client-runtime
COPY infra/relay infra/relay

ENV HOST=0.0.0.0 \
    PORT=8787 \
    RELAY_DATA_DIR=/data

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "infra/relay/src/nodeServer.ts"]
