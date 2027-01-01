# syntax=docker/dockerfile:1
FROM rust:1.101-slim-bookworm AS engine
WORKDIR /build
COPY native/Cargo.toml native/Cargo.lock ./
COPY native/src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    cargo build --locked --release && cp target/release/remindarr-engine /remindarr-engine

FROM oven/bun:1.5.0 AS dependencies
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json ./frontend/

FROM dependencies AS frontend
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --ignore-scripts
COPY frontend/ ./frontend/
COPY scripts/check-toolchain.ts scripts/prune-sourcemaps.ts ./scripts/
RUN bun run build:frontend && bun run prune:maps

FROM dependencies AS server
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --production --ignore-scripts --filter remindarr
COPY server/ ./server/
COPY drizzle/ ./drizzle/
COPY tsconfig.json ./

FROM oven/bun:1.5.0-slim
WORKDIR /app
COPY --from=server /app/ ./
COPY --from=engine /remindarr-engine ./native/target/release/remindarr-engine
COPY --from=frontend /app/frontend/dist ./frontend/dist
RUN mkdir -p /app/data && chown bun:bun /app/data && chmod 700 /app/data
USER bun
ENV NODE_ENV=production DB_PATH=/app/data/remindarr.db BIND_ADDRESS=0.0.0.0 PORT=3000 BASE_URL=http://localhost:3000
EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["bun", "--no-install", "server/index.ts"]
