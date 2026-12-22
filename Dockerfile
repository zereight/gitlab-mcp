# bookworm-slim (glibc): node:*-alpine (musl) crashes under QEMU arm64
# emulation with "uncaught target signal 4 (Illegal instruction)" during npm ci,
# hanging the multi-platform CI build until the job timeout.
FROM node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS builder

COPY . /app
COPY tsconfig.json /tsconfig.json

WORKDIR /app

# npm ci installs exactly package-lock.json (checked by integrity hash) and
# runs the prepare script, which builds build/.
RUN --mount=type=cache,target=/root/.npm npm ci

# Replace node_modules with production dependencies for the release stage.
RUN --mount=type=cache,target=/root/.npm-production npm ci --ignore-scripts --omit=dev

FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS release

# MCP Registry OCI ownership check; must match "name" in server.json.
LABEL io.modelcontextprotocol.server.name="io.github.zereight/gitlab-mcp"

WORKDIR /app

COPY --from=builder /app/build /app/build
COPY --from=builder /app/package.json /app/package.json
COPY --from=builder /app/package-lock.json /app/package-lock.json
# Copied, not installed here: this stage is Alpine, so npm would hit the arm64
# crash described above. Safe while no production dependency has native code.
COPY --from=builder /app/node_modules /app/node_modules

ENV NODE_ENV=production

EXPOSE 3002

USER node

ENTRYPOINT ["node", "build/index.js"]
