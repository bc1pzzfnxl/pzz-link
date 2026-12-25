# syntax=docker/dockerfile:1

FROM oven/bun:1.5.0-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.5.0-slim
WORKDIR /app
ENV NODE_ENV=production \
    UI_HOST=0.0.0.0 \
    UI_PORT=8080 \
    PZZ_LINK_MCP_HOST=0.0.0.0 \
    PZZ_LINK_MCP_PORT=8090 \
    PZZ_LINK_DB_PATH=/data/faved.db \
    PZZ_LINK_IMAGE_DIR=/data/img \
    SITE_NAME="pzz-link"

COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock ./
COPY src ./src
COPY scripts/init-db.ts ./scripts/init-db.ts
COPY public ./public

# The official Bun image provides the unprivileged "bun" user (uid 1000).
# Make sure the mounted data directory is writable by that user.
USER bun

EXPOSE 8080 8090 8091
CMD ["bun", "src/server.ts"]
