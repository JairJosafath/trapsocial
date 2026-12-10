# syntax=docker/dockerfile:1
#
# The SocialTrap relay. Build it from the root of the repository, because it
# needs packages/core next to packages/relay:
#
#   docker build -f packages/relay/Dockerfile -t socialtrap-relay .
#
# packages/relay/compose.yaml does exactly that. The official Node image
# exists for arm64 (the Raspberry Pi 5) and amd64 (a development machine), and
# nothing here depends on the architecture, so the same file builds on both.

FROM node:22-bookworm-slim AS build
WORKDIR /app
# The manifests of every workspace: `npm ci` checks them against the lockfile.
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/backend/package.json packages/backend/
COPY packages/relay/package.json packages/relay/
COPY packages/web/package.json packages/web/
COPY infra/package.json infra/
RUN npm ci --workspace @socialtrap/core --workspace @socialtrap/relay --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/relay packages/relay
RUN npx tsc -b packages/relay

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    SOCIALTRAP_DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/backend/package.json packages/backend/
COPY packages/relay/package.json packages/relay/
COPY packages/web/package.json packages/web/
COPY infra/package.json infra/
RUN npm ci --omit=dev --workspace @socialtrap/core --workspace @socialtrap/relay \
    && npm cache clean --force
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/relay/dist packages/relay/dist
# The one volume: settings, the queue, rejected envelopes and sessions.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
# No EXPOSE: the relay makes outgoing connections only.
ENTRYPOINT ["node", "packages/relay/dist/main.js"]
CMD ["run"]
