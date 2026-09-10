# syntax=docker/dockerfile:1
#
# Shortly web client — built with Node, served by nginx.
#
# Build from the REPOSITORY ROOT:
#   docker build -f client/Dockerfile -t shortly-client .
# The context must include packages/shared, which the client imports its types
# from.

# ---------------------------------------------------------------------------
# Stage 1 — build
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Manifests first for layer caching — see server/Dockerfile for the full
# reasoning. Every workspace manifest is required; `npm ci` resolves the whole
# graph and fails on a missing member.
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

# The server's `postinstall` runs `prisma generate`, which needs this schema
# even though the client never touches Prisma.
COPY server/prisma ./server/prisma

# `prepare` (husky) needs a .git directory that images do not have.
RUN npm pkg delete scripts.prepare && npm ci

COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY client ./client

# Vite reads `import.meta.env.MODE`; this makes it a production build with
# minification and no dev warnings.
ENV NODE_ENV=production
RUN npm run build --workspace @shortly/client

# ---------------------------------------------------------------------------
# Stage 2 — serve
# ---------------------------------------------------------------------------
# nginx:alpine is fine here — no native modules, so musl costs nothing, and the
# resulting image is a fraction of the Node one. Node itself is absent entirely:
# the output is static files, so shipping a runtime would be pure attack surface.
FROM nginx:alpine AS runtime

COPY --from=builder /app/client/dist /usr/share/nginx/html
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
# Included per static location by the config above. The path here is the one
# those `include` directives name — change one and you must change the other, and
# nginx fails to start rather than serving unprotected, which is the good outcome.
COPY client/security-headers.conf /etc/nginx/security-headers.conf

EXPOSE 80

# Checks nginx itself, not the API behind it. A failing upstream should not make
# this container unhealthy — that is the API's own health check to report.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/index.html > /dev/null || exit 1

# The official image's entrypoint handles signals correctly and runs nginx in
# the foreground, so no CMD override is needed.
