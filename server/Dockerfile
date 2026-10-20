# syntax=docker/dockerfile:1
#
# Shortly API and analytics worker.
#
# ONE image serves both processes — they share all their code and differ only in
# entrypoint, chosen at run time by SHORTLY_ENTRY (see CMD at the bottom). A
# single build and a single vulnerability surface covers both.
#
# Build from the REPOSITORY ROOT, not from server/:
#   docker build -f server/Dockerfile -t shortly-api .
# The build context must include packages/shared, which server/ depends on.

# Which stage the build produces: `runtime` (the API and worker) or `migrate`.
#
# Compose selects a stage with `target:`; platforms that cannot — Railway builds
# whatever the Dockerfile ends with — pass this as a build argument instead,
# from a service variable of the same name. Declared before the first FROM so
# the final `FROM ${SHORTLY_TARGET}` below can see it.
ARG SHORTLY_TARGET=runtime

# ---------------------------------------------------------------------------
# Base
# ---------------------------------------------------------------------------
# Debian slim, NOT alpine, and this is a deliberate choice rather than a habit.
#
# `argon2` is a native module. Alpine uses musl libc, for which no prebuilt
# binary is published, so npm falls back to compiling from source — which fails
# outright unless python3/make/g++ are installed, adding several minutes and
# ~200 MB to the image. The glibc image has a prebuild and installs in seconds.
FROM node:22-bookworm-slim AS base
WORKDIR /app

# ---------------------------------------------------------------------------
# Stage 1 — build
# ---------------------------------------------------------------------------
FROM base AS builder

# Manifests first, sources later. Docker caches each layer by the files it
# copies, so dependencies are only reinstalled when a package.json actually
# changes — not on every source edit.
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY server/package.json ./server/
# The client manifest is required even though this image never runs the client:
# `npm ci` resolves the whole workspace graph and fails on a missing member.
COPY client/package.json ./client/

# Must precede `npm ci`. The server's `postinstall` runs `prisma generate`,
# which reads this schema — without it, install fails.
COPY server/prisma ./server/prisma

# `npm pkg delete scripts.prepare` strips the husky hook installer.
#
# `prepare` runs on every `npm ci`, and husky needs a `.git` directory — which
# `.dockerignore` correctly excludes. Git hooks are a developer-machine concern
# with no meaning inside an image, so the script is removed rather than worked
# around. Only *our* scripts are affected; dependencies' install scripts (such
# as argon2 fetching its prebuilt binary) still run.
#
# `npm ci` over `npm install`: it installs exactly what the lockfile pins and
# errors if the lockfile is out of date, which is what a reproducible build needs.
# The root `postinstall` (which builds packages/shared) is stripped too: its
# script is not copied into this layer, and the shared package is built
# explicitly below once its sources are. `npm pkg delete` edits only the root
# manifest, so the server's own `postinstall` (prisma generate) still runs.
RUN npm pkg delete scripts.prepare scripts.postinstall && npm ci

# Sources, in dependency order.
COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY server ./server

# `tsc -b server`, not the root `npm run build`.
#
# The root tsconfig is a solution file referencing all three projects, including
# `client` — which this image deliberately does not copy, so a whole-solution
# build fails on the missing tsconfig. Naming the server project builds exactly
# it plus its references, so `packages/shared` is still compiled first.
RUN npx tsc -b server

# ---------------------------------------------------------------------------
# Stage 2 — migrate
# ---------------------------------------------------------------------------
# A throwaway stage for running `prisma migrate deploy`, built from the builder
# so it keeps the complete Prisma CLI and the migrations directory.
#
# Why it is separate from the runtime image: the runtime prunes Prisma's dev
# tooling to save ~60 MB, and the CLI needs some of it — so the lean image can
# serve traffic but cannot migrate. Rather than un-prune (and carry the tooling
# in every running replica forever), migrations run from this image once, at
# deploy time, and are never part of the long-lived containers.
FROM builder AS migrate
WORKDIR /app/server
CMD ["npx", "prisma", "migrate", "deploy"]

# ---------------------------------------------------------------------------
# Stage 3 — runtime
# ---------------------------------------------------------------------------
FROM base AS runtime

# Set before `npm ci` so the install itself knows it is a production install.
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY server/package.json ./server/
COPY client/package.json ./client/
COPY server/prisma ./server/prisma

# Both of our lifecycle scripts are removed here, for different reasons:
#
#   • `prepare` → husky, which needs a .git directory that images do not have.
#   • `postinstall` → `prisma generate`, which needs the Prisma CLI. The CLI is
#     a devDependency and is deliberately absent from this stage. Regenerating
#     would be wasted work anyway: the generated client was compiled in the
#     builder and arrives with `server/dist` below.
#
# Dependencies' own install scripts are untouched, so argon2 still fetches its
# prebuilt native binary.
#
# `--workspace @shortly/server` matters as much as `--omit=dev`.
#
# `npm ci` at a workspace root installs *every* workspace's dependencies — so an
# unscoped install drags react, react-dom and recharts into the API image, none
# of which any server process will ever require. Scoping to the one workspace
# that actually runs here removes them.
# Install and prune in ONE layer.
#
# Docker layers are additive: an `rm -rf` in a later instruction hides files but
# does not reclaim their bytes, because the layer beneath still contains them.
# Deleting in the same RUN that created them is the only way to actually shrink
# the image.
#
# What is pruned and why: `@prisma/client@7` declares the `prisma` CLI as a
# *production* dependency, so `--omit=dev` cannot remove it. The CLI is the root
# of almost all the weight in this image, and none of it is reachable from a
# running API:
#
#   prisma + @prisma/config    the CLI itself, and its config loader
#   effect (34 MB)             pulled in by @prisma/config
#   react + react-dom (7 MB)   Prisma Studio is a React app
#   elkjs, es-toolkit (25 MB)  Studio's graph layout and utilities
#   @electric-sql (26 MB)      the local dev-database provisioner
#   typescript (24 MB)         declared by @prisma/client for *generating* the
#                              client; the generated output is plain JavaScript
#
# Migrations do not need any of it either — they run from the separate `migrate`
# stage above, which is built from `builder` and keeps the complete CLI. That
# split is what makes this prune safe: nothing in the long-lived container ever
# shells out to `prisma`.
#
# Together this removes ~180 MB, taking the image from ~857 MB to ~660 MB.
#
# The query engine is deliberately NOT pruned. We connect through the PrismaPg
# driver adapter, which does not use it, but the margin between "unused" and
# "unused until some code path touches it" is not worth ~28 MB.
#
# Verified after every change by running the container against a real database
# and exercising an actual Prisma read *and* write — a container that merely
# starts proves nothing, because Prisma resolves lazily and a missing module
# would not surface until the first query.
RUN npm pkg delete scripts.prepare scripts.postinstall \
  && npm ci --omit=dev --workspace @shortly/server --include-workspace-root \
  && rm -rf \
    node_modules/@prisma/studio-core \
    node_modules/@prisma/dev \
    node_modules/prisma \
    node_modules/@prisma/config \
    node_modules/effect \
    node_modules/@electric-sql \
    node_modules/elkjs \
    node_modules/es-toolkit \
    node_modules/react-dom \
    node_modules/react \
    node_modules/typescript \
  && npm cache clean --force

# Compiled JavaScript from the builder. The TypeScript sources never enter this
# image, which keeps it small and means the shipped artefact is exactly what was
# built and tested.
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/server/dist ./server/dist

# The `node` user ships with the base image. Running as root would mean a
# container escape starts with root on the host namespace.
USER node

WORKDIR /app/server
EXPOSE 4000

# Liveness, not readiness. `/ready` checks Postgres and Redis; a blip there
# would make Docker restart a perfectly healthy process, turning a recoverable
# dependency outage into a restart loop.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# `node` directly — NEVER `npm start`.
#
# With npm in front, npm is PID 1 and does not forward SIGTERM to the node
# process beneath it. The graceful shutdown in server.ts — draining in-flight
# requests, flushing the click buffer, closing Redis then Postgres — would never
# run, and every deploy would sever live requests and drop buffered analytics.
#
# The entrypoint is chosen at run time, so the worker can use this same image
# on platforms that cannot override a service's command from config (Railway's
# CLI): set SHORTLY_ENTRY=dist/workers/clickWorker.js. The shell is only there
# to expand the variable — `exec` then REPLACES it with node, so node is still
# PID 1 and receives SIGTERM directly. Without the `exec`, sh would be PID 1 and
# swallow the signal exactly as npm does. Compose's `command:` still overrides
# this outright.
ENV SHORTLY_ENTRY=dist/server.js
CMD ["sh", "-c", "exec node \"$SHORTLY_ENTRY\""]

# ---------------------------------------------------------------------------
# Final — whichever stage SHORTLY_TARGET names (default: runtime)
# ---------------------------------------------------------------------------
# Must stay the LAST stage: a build without `--target` produces the last stage,
# which is what platforms without stage selection rely on. It inherits the
# chosen stage's user, workdir, healthcheck and command unchanged.
FROM ${SHORTLY_TARGET} AS final
