# Shortly

A production-grade URL shortener with click analytics, authentication, and a pluggable
short-code engine.

> **Status:** feature-complete and running locally under Docker Compose; not yet deployed to a
> public URL.
>
> - [`docs/DESIGN.md`](docs/DESIGN.md) — the system-design document: capacity math, the trade-off
>   behind each decision, known limitations, and what changes at 100x. **Start here.**
> - [`docs/WORKFLOW.md`](docs/WORKFLOW.md) — the original plan and the 10-phase build order.
> - [`docs/DEPLOY.md`](docs/DEPLOY.md) — how to deploy it: one server with Compose, or Railway.
> - [`docs/PHASE-10.md`](docs/PHASE-10.md) — containerisation notes from the build.

---

## Features

- **Shorten** with or without an account; custom aliases, bulk create, and `Idempotency-Key`
  support so a retried request never creates a duplicate.
- **Control** each link: expiry, click limits, password protection, enable/disable, and editing
  everything after creation. Visitors opening a protected link in a browser land on an unlock page.
- **Analytics** per link and per account: clicks over time, unique visitors, countries, cities,
  referrers, devices and browsers, with bots excluded by default and CSV export.
- **Link previews** — the worker fetches each new link's page title through an SSRF-hardened
  fetcher that checks addresses at connect time (see `docs/DESIGN.md` §6).
- **UTM campaign builder** in the create form, and QR codes (PNG/SVG) for every link.
- **API keys** for scripts, with OpenAPI docs at `/api/docs`.
- **Your data**: change password (signs out other devices), download a full JSON export, or
  permanently delete the account and everything it owns.
- **Admin console** for platform stats and link moderation.

---

## Why this project is built the way it is

Shortly is **read-optimised**: a link is created once and opened many times, roughly a 100:1
ratio. Every significant decision follows from that one fact.

- **The redirect never touches Postgres on a cache hit.** `GET /:code` resolves from Redis and
  falls back to the database only on a miss, re-warming the cache on the way out.
- **The redirect never waits on an analytics write.** Click events are pushed onto a BullMQ queue
  and drained by a _separate worker process_, so if analytics backs up, redirects keep serving.
- **We return 302, not 301.** A 301 is cached by the browser permanently, which would silently
  kill analytics and make a link impossible to edit or revoke.
- **The API contract is defined once.** [`packages/shared`](packages/shared) holds the Zod schemas
  that the server validates with _and_ that the client infers its TypeScript types from. Rename a
  field and the frontend stops compiling, rather than breaking in production.

---

## Tech stack

| Layer       | Choice                                            |
| ----------- | ------------------------------------------------- |
| Language    | TypeScript 6 (strict, `noUncheckedIndexedAccess`) |
| Runtime     | Node.js 22 LTS                                    |
| API         | Express 5                                         |
| Database    | PostgreSQL 16 + Prisma                            |
| Cache/Queue | Redis 7 + BullMQ                                  |
| Validation  | Zod 4                                             |
| Logging     | Pino (structured JSON)                            |
| Metrics     | Prometheus (`prom-client`) at `/metrics`          |
| Security    | Helmet + CORS, CSP on the API and the SPA         |
| Frontend    | React 19 + Vite + Tailwind + TanStack Query       |
| Testing     | Vitest + Supertest + Playwright                   |
| Container   | Docker + Compose, GitHub Actions CI               |

---

## Getting started

### Prerequisites

- **Node.js ≥ 22** — `node -v`
- **Docker Desktop** — required for Postgres and Redis
  ([download](https://www.docker.com/products/docker-desktop/))

### Setup

```bash
# 1. Install dependencies for every workspace
npm install

# 2. Create your local environment file
cp .env.example .env

# 3. Generate three DISTINCT secrets and paste them into .env
#    (JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, IP_HASH_PEPPER)
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

# 4. Start Postgres and Redis
npm run docker:up

# 5. Run the API (and the shared package in watch mode)
npm run dev
```

The API listens on <http://localhost:4000>. Verify it:

```bash
curl http://localhost:4000/health
# {"status":"ok","uptime":1.23,"timestamp":"..."}
```

> If a required variable is missing, the process **exits immediately** and prints every problem at
> once. That is deliberate — misconfiguration should fail at boot, where a deploy notices, rather
> than surfacing as an `undefined` hours later.

---

## Commands

| Command                                           | What it does                                          |
| ------------------------------------------------- | ----------------------------------------------------- |
| `npm run dev`                                     | Shared package (watch) + API with hot reload          |
| `npm run build`                                   | Builds every workspace in dependency order (`tsc -b`) |
| `npm run typecheck`                               | Type-checks the whole monorepo                        |
| `npm run lint`                                    | ESLint with **type-aware** rules                      |
| `npm run lint:fix`                                | Auto-fix what ESLint can                              |
| `npm run format`                                  | Prettier over the repo                                |
| `npm test`                                        | Runs each workspace's unit tests                      |
| `npm run test:integration`                        | API against real Postgres + Redis (needs `docker:up`) |
| `npm run test:e2e`                                | Playwright journeys in a real browser                 |
| `npm run test:coverage:merged -w @shortly/server` | Unit + integration coverage, merged and gated         |
| `npm run docker:up`                               | Start Postgres + Redis                                |
| `npm run docker:down`                             | Stop them                                             |
| `npm run docker:reset`                            | **Destroys volumes** and starts clean                 |
| `npm run docker:logs`                             | Tail container logs                                   |

---

> **Port 6379 already taken?** Run Shortly's Redis elsewhere with `REDIS_PORT=6380 npm run
docker:up`, then point the tests at it with `TEST_REDIS_URL=redis://localhost:6380` (and the app
> with `REDIS_URL`). The integration setup flushes Redis between tests, so it refuses to run against
> an instance holding keys Shortly did not write.

---

## Repository layout

```
Shortly/
├─ packages/shared/   # Zod schemas + types + constants — the API contract
│  └─ src/
│     ├─ constants.ts       limits, base62 alphabet, reserved codes
│     ├─ schemas/           per-feature request/response schemas
│     └─ types/api.ts       response envelope + error codes
├─ server/            # Express API and analytics worker
│  └─ src/
│     ├─ config/env.ts      Zod-validated configuration (boots or dies)
│     ├─ common/logger.ts   structured logging with secret redaction
│     ├─ app.ts             middleware + route assembly (no listen)
│     └─ server.ts          port binding + graceful shutdown
│     ├─ middleware/       auth, validation, rate limits, security headers,
│     │                    idempotency keys
│     ├─ modules/          urls, redirect, auth, analytics, apiKeys, admin
│     └─ workers/          the analytics worker — its own process
├─ client/            # React 19 SPA: landing, auth, dashboard, analytics
├─ e2e/               # Playwright journeys against the real stack
├─ docs/
│  ├─ DESIGN.md       # capacity math, trade-offs, limitations, 100x plan
│  ├─ WORKFLOW.md     # the original plan and build order
│  ├─ DEPLOY.md       # deployment guide
│  └─ PHASE-10.md     # containerisation notes
├─ docker-compose.yml      # Postgres + Redis for development
└─ docker-compose.prod.yml # the full stack: postgres, redis, api, worker, client
```

**Why `app.ts` and `server.ts` are separate:** `app.ts` exports the assembled Express app without
binding a port, so integration tests can drive the real application in-process through Supertest —
no port allocation, no teardown races.

---

## Conventions

- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org)
  (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `build:`, `ci:`, `chore:`), enforced by
  commitlint on the `commit-msg` hook.
- **Pre-commit** runs lint-staged: ESLint `--fix` and Prettier over staged files only.
- **Comments explain _why_, not _what_.** Every module opens with its role in the architecture, and
  non-obvious decisions (cache TTLs, retry bounds, `.pipe()` ordering) carry an inline rationale.
- **No module reads `process.env` directly** except `config/env.ts`. That keeps the entire
  configuration surface auditable from one file.

---

## Notes on pinned versions

TypeScript is pinned to **6.x** even though 7.x is released: `typescript-eslint@8` declares a peer
range of `<6.1.0`, and upgrading would silently disable type-aware linting — which is where
`no-floating-promises` comes from. That rule catches un-awaited promises in request handlers, which
is the single most common source of swallowed errors in an async Node service. Revisit once
typescript-eslint ships TS 7 support.

---

## License

MIT
