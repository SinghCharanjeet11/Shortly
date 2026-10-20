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
# The root `postinstall` (which builds packages/shared) is stripped too: its
# script is not copied into this layer, and the shared package is built
# explicitly below once its sources are. `npm pkg delete` edits only the root
# manifest, so the server's own `postinstall` (prisma generate) still runs.
RUN npm pkg delete scripts.prepare scripts.postinstall && npm ci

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
# Into templates/, not conf.d/: the image's entrypoint renders every
# `*.template` here into conf.d/ with envsubst before nginx starts, which is how
# the API's address becomes configurable per platform.
COPY client/nginx.conf /etc/nginx/templates/default.conf.template

# Defaults for the template. The filter restricts substitution to our own
# variables, so nothing in the environment can ever rewrite an nginx `$var`.
ENV API_UPSTREAM=api:4000     NGINX_ENVSUBST_FILTER=^API_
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
