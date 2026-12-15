<div align="center">

# Shortly

**A URL shortener with honest click analytics, built like a production service: redirects served from cache, analytics in their own process, and no IP address ever stored.**

![API](https://img.shields.io/badge/API-Express%205-000000?logo=express&logoColor=white)
![Frontend](https://img.shields.io/badge/frontend-React%2019%20%2B%20Vite-61DAFB?logo=react&logoColor=black)
![Database](https://img.shields.io/badge/database-PostgreSQL%2016%20%2B%20Prisma-4169E1?logo=postgresql&logoColor=white)
![Cache and queue](https://img.shields.io/badge/cache%20%26%20queue-Redis%207%20%2B%20BullMQ-DC382D?logo=redis&logoColor=white)
![Language](https://img.shields.io/badge/TypeScript-6%2C%20strict-3178C6?logo=typescript&logoColor=white)
![Tests](https://img.shields.io/badge/tests-213%20unit%20%C2%B7%20107%20integration%20%C2%B7%2013%20e2e-blue)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

## Table of contents

- [Why this exists](#why-this-exists)
- [How it works](#how-it-works)
- [Features](#features)
- [How it is different](#how-it-is-different)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Engineering highlights](#engineering-highlights)
- [Security posture](#security-posture)
- [Getting started](#getting-started)
- [Testing](#testing)
- [Deployment](#deployment)
- [Project structure](#project-structure)
- [Status and roadmap](#status-and-roadmap)
- [Ground rules for contributors](#ground-rules-for-contributors)
- [Author](#author)

## Why this exists

Shortening a URL is a five-minute tutorial. Running a shortener that stays fast, keeps its numbers honest and cannot be turned against its own network is not.

The hard part follows from one ratio: a short link is **created once and opened many times**, roughly 100 to 1. Every design decision here comes from that fact and from the few constraints around it:

| Constraint                             | What it forces                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| Opens vastly outnumber creates         | The redirect never touches Postgres on a cache hit and never waits on a write |
| Links must stay editable and countable | Every redirect is a `302`, never a `301` that browsers cache for good         |
| Analytics must not slow redirects      | Clicks go onto a durable queue, drained by a separate worker process          |
| Numbers people will quote              | Bots are recorded but set aside, so "clicks" means people                     |
| Visitor privacy                        | IP addresses are hashed with a secret pepper before anything is written       |
| Anyone can submit a URL                | Every destination and preview fetch is checked against SSRF, at connect time  |

The result is a full product: a landing page where anyone can shorten a link, a dashboard, per-link analytics, QR codes, API keys and an admin console, with the reasoning for each decision written down in [`docs/DESIGN.md`](docs/DESIGN.md).

## How it works

A visitor opens a short link. Only the left half of this diagram happens while they wait.

```mermaid
flowchart LR
    A["Visitor opens /spring-26"] --> B["Look up the code<br/>Redis"]
    B -->|miss| C["Postgres<br/>then re-warm the cache"]
    B -->|hit| D["Check expiry,<br/>click limit, password"]
    C --> D
    D --> E["302 Found"]
    D -.->|enqueue, never awaited| Q[("BullMQ queue")]
    Q --> W["Click worker"]
    W --> H["Hash the IP, read country,<br/>referrer and device, flag bots"]
    H --> P[("Postgres<br/>batched insert")]
    P --> DASH["Dashboard,<br/>seconds later"]
```

A missing code is cached too, so a flood of requests for codes that do not exist cannot reach the database. A password-protected link sends a browser to an unlock page instead of the destination.

## Features

| Feature                    | What it does                                                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Shorten without an account | Paste a link on the landing page and get a short one back. Links without a scheme get `https://` added.                     |
| Custom aliases             | Choose the code yourself (`/spring-26`) instead of seven random characters.                                                 |
| Expiry and click limits    | A link stops working at a set time or after a set number of opens. The limit is exact, even with caching.                   |
| Password protection        | Visitors see an unlock page. Link passwords are hashed with Argon2id, like account passwords, and guesses are rate limited. |
| Per-link analytics         | Clicks over time, unique visitors, countries, cities, referrers, devices and browsers, from 24 hours to all time.           |
| Bots set aside             | Crawlers and link-preview bots are recorded but excluded from the headline numbers.                                         |
| CSV export                 | Any range of a link's analytics as a file.                                                                                  |
| QR codes                   | PNG or SVG for every link, pointing at the short link so it keeps counting.                                                 |
| UTM campaign builder       | Add `utm_source`, `utm_medium` and `utm_campaign` from the create form.                                                     |
| Link previews              | The worker fetches each new link's page title through an SSRF-hardened fetcher.                                             |
| Edit, disable, delete      | Change the destination, title or code later. Disable a link and enable it again without losing its history.                 |
| API keys                   | Create and revoke keys for scripts. Only a hash is stored, and the key is shown once.                                       |
| Idempotent creates         | Send an `Idempotency-Key` and a retried request never creates a duplicate link.                                             |
| OpenAPI docs               | Interactive documentation at `/api/docs`, the spec at `/api/docs.json`.                                                     |
| Your data                  | Change your password (signs out other devices), download a JSON export, or delete the account and everything it owns.       |
| Admin console              | Platform totals and moderation: search every link and ban one with a recorded reason.                                       |
| Light and dark themes      | Remembered per browser, applied before the first paint so there is no flash.                                                |

What each role can reach:

| Role    | Can do                                                                                     |
| ------- | ------------------------------------------------------------------------------------------ |
| Visitor | Shorten links anonymously, open links, unlock protected links                              |
| `USER`  | Everything above, plus the dashboard, analytics, settings and API keys for their own links |
| `ADMIN` | Everything above, plus platform stats and moderation of every link                         |

API keys can manage links but are refused by the routes that change a password, export an account, delete it, or reach the admin console. Those need a signed-in session.

## How it is different

|                        | A typical shortener project                | Shortly                                                                               |
| ---------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------- |
| Redirect path          | Database query on every open               | Redis first, with negative caching; Postgres only on a miss                           |
| Recording a click      | Synchronous insert before the redirect     | Durable queue and a separate worker; redirects survive an analytics outage            |
| Redirect status        | Often `301`                                | Always `302`, so links stay editable and every open is counted                        |
| Short codes            | Sequential ids, enumerable                 | Random base62 from a CSPRNG behind a swappable strategy interface                     |
| Bots                   | Counted as visitors                        | Recorded and set aside                                                                |
| Visitor IPs            | Stored as-is                               | Hashed with a secret pepper; the raw address is never written                         |
| Malicious destinations | Accepted                                   | Private, loopback and cloud-metadata addresses refused, checked again at connect time |
| API contract           | Types duplicated between client and server | One Zod package both sides compile against                                            |
| Failure on bad config  | `undefined` at runtime, hours later        | The process refuses to start and lists every problem                                  |

## Tech stack

| Layer                   | Technology                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------- |
| Language                | TypeScript 6, strict with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` |
| Runtime                 | Node.js 22 LTS                                                                        |
| API                     | Express 5                                                                             |
| Database                | PostgreSQL 16, Prisma 7                                                               |
| Cache and queue         | Redis 7, BullMQ                                                                       |
| Validation and contract | Zod 4, in a shared workspace package                                                  |
| Auth                    | JWT access tokens, rotating refresh tokens in an `HttpOnly` cookie, Argon2id          |
| Observability           | Pino structured logs with secret redaction, Prometheus metrics                        |
| Frontend                | React 19, Vite 8, Tailwind CSS v4, TanStack Query 5, React Router 7                   |
| Charts                  | Plain SVG, no chart library                                                           |
| Fonts                   | Self-hosted Raleway and Open Sans, no third-party requests                            |
| Tests                   | Vitest, Supertest, Playwright                                                         |
| Delivery                | Docker multi-stage builds, nginx, Docker Compose, GitHub Actions                      |

## Architecture

### System

Five processes. Only nginx is reachable from outside; it serves the built React app and proxies the API, so the browser sees a single origin.

```mermaid
flowchart TB
    U["Browser"] -->|"HTTPS, one origin"| N

    subgraph Stack["docker-compose.prod.yml"]
        N["client<br/>nginx: SPA + reverse proxy"]
        N -->|"/api, /health, short codes"| API["api<br/>Express 5"]
        API --> R[("Redis<br/>cache + queues<br/>noeviction, AOF")]
        API --> PG[("PostgreSQL")]
        R --> WK["worker<br/>clicks, previews,<br/>maintenance"]
        WK --> PG
        M["migrate<br/>one-shot job"] --> PG
    end
```

### Why the worker is its own process

Sharing a process shares an event loop. A slow batch insert would add latency to concurrent redirects, and an analytics bug that crashed the process would take redirects with it. As a separate process, the failure domain matches the priority: if analytics stops, links keep working and the queue waits.

### A click, end to end

```mermaid
sequenceDiagram
    actor V as Visitor
    participant N as nginx
    participant API as API
    participant R as Redis
    participant Q as Queue
    participant W as Worker
    participant PG as Postgres

    V->>N: GET /spring-26
    N->>API: proxy
    API->>R: get the cached link
    R-->>API: link
    API->>R: increment click counter (exact cap)
    API->>Q: enqueue click event
    API-->>V: 302 Found, Location: destination
    Q->>W: deliver event
    W->>W: hash IP with pepper, parse UA, flag bots
    W->>PG: batched insert
```

### Short-code generation

Strategies sit behind one interface (`server/src/utils/shortCode/types.ts`), chosen at boot by `SHORT_CODE_STRATEGY`.

| Strategy                   | Mechanism                                   | Why it is not the default                                                                 |
| -------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Random base62** (in use) | CSPRNG over the alphabet, retry on conflict |                                                                                           |
| Hash truncation            | `sha256(url + salt)`, first 7 characters    | Reveals that two users shortened the same URL                                             |
| Counter + base62           | Encode a monotonic id                       | Enumerable: one code tells you the next                                                   |
| Key generation service     | Pre-generated key blocks                    | A second service and a new failure mode, for collisions that 3.5 trillion codes make rare |

### Sessions

```mermaid
sequenceDiagram
    participant B as Browser
    participant API as API

    B->>API: POST /api/v1/auth/login
    API-->>B: access token (15 min) + refresh cookie (HttpOnly, SameSite=Strict)
    Note over B: access token kept in memory only
    B->>API: POST /api/v1/auth/refresh (cookie)
    API-->>B: new access token + new refresh cookie
    Note over API: the old refresh token is revoked.<br/>If it is ever presented again, every session<br/>for that account is revoked: it was stolen.
```

## Engineering highlights

- **The redirect path is built for the 100:1 ratio.** Cache first with negative caching; the cache TTL is clamped to the link's own expiry so an expired link is never served from cache; click caps stay exact through an atomic Redis counter.
- **SSRF is treated as the real vulnerability.** Destinations are validated on create, and the preview fetcher pins DNS resolution and re-checks the address on every connection and redirect hop, which closes DNS rebinding.
- **The guard order is not an oracle.** The password check runs last, after expiry and the click cap, so probing a protected link reveals nothing about its state.
- **One contract, compiled twice.** `packages/shared` holds the Zod schemas the server validates with and the client infers its types from. Renaming a field breaks the frontend build, not production.
- **Configuration fails at boot.** `config/env.ts` validates every variable with Zod and exits listing every problem at once. No other module reads `process.env`.
- **Scheduled maintenance runs once, however many workers run.** It is a BullMQ job scheduler on its own queue, upserted idempotently by each worker on boot.
- **Graceful shutdown.** `node` is PID 1 in the containers, so `SIGTERM` reaches it directly and open connections drain before exit.
- **The frontend ships what it needs.** No chart library and no third-party fonts or scripts; the main bundle is about 112 KB gzipped.
- **Coverage is gated where it means something.** Unit and integration coverage are merged and gated on the union, while the unit gate guards the security-critical pure logic on every run.

## Security posture

| Surface                       | Exposure                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /health`                 | Public. Liveness only.                                                                                 |
| `GET /ready`                  | Public. Reports whether the database and cache are reachable, nothing else.                            |
| `GET /metrics`                | Internal. Served by the API for a scraper on the private network; the public nginx returns 404 for it. |
| `/api/docs`, `/api/docs.json` | Public by design: the API is documented.                                                               |
| `/api/v1/*`                   | Authenticated per route; users only ever see their own links.                                          |
| `/api/v1/admin/*`             | `ADMIN` only, and session only: API keys are refused.                                                  |
| `GET /:code`                  | Public redirects, served from cache.                                                                   |
| `POST /:code/unlock`          | Public, rate limited like login.                                                                       |

- Account and link passwords are hashed with **Argon2id**. API keys and refresh tokens are stored only as hashes.
- The refresh token lives in an `HttpOnly`, `SameSite=Strict`, `Secure` cookie scoped to the auth routes. **Reuse of a rotated token revokes every session** for that account.
- JWT verification pins `HS256`, so `alg: none` and algorithm-confusion tokens are rejected.
- **Rate limits**: 10 links an hour anonymously and 100 signed in; 5 login, sign-up or link-unlock attempts per 15 minutes. Limits key on the real client IP through a configured proxy-hop count, so `X-Forwarded-For` cannot be forged.
- A link owned by someone else returns **404, not 403**, so the API never confirms that a resource exists.
- **Security headers** from Helmet on the API, and a strict Content Security Policy on the site: scripts, styles, fonts and connections from the same origin only. `X-Frame-Options: DENY`.
- Visitor IP addresses are hashed with a secret pepper. Individual click rows are never returned by the API, only aggregates.
- Request bodies are capped at 100 KB. Logs redact authorization headers, cookies and passwords.

The security behaviour is covered by unit and integration tests in `server/tests/`, so a hole cannot quietly reopen.

## Getting started

### Prerequisites

- Node.js 22 or newer
- Docker Desktop, for Postgres and Redis

### Setup

```bash
# 1. Install every workspace (also builds the shared package and the Prisma client)
npm install

# 2. Create your environment file
cp .env.example .env

# 3. Generate three different secrets and paste them into .env:
#    JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, IP_HASH_PEPPER
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"

# 4. Start Postgres and Redis
npm run docker:up

# 5. Create the database schema, and optionally load demo data
npm run db:deploy -w @shortly/server
npm run db:seed -w @shortly/server

# 6. Run everything: shared package, API, worker and the React app
npm run dev
```

Open <http://localhost:5173>. The API is on <http://localhost:4000>, and <http://localhost:4000/health> should answer `{"status":"ok"}`.

If a required variable is missing, the API exits immediately and lists every problem. That is deliberate: misconfiguration should fail at boot, not as an `undefined` hours later.

### Demo accounts

Created by `npm run db:seed`, password `Password123` for both. The seed refuses to run when `NODE_ENV=production`, so these accounts can only exist in local development.

| Email               | Role                                          |
| ------------------- | --------------------------------------------- |
| `demo@shortly.dev`  | USER, with sample links and 30 days of clicks |
| `admin@shortly.dev` | ADMIN                                         |

### A five-minute walkthrough

1. On the landing page, paste a long link and press **Shorten URL**. Open the short link it gives you.
2. Sign in as `demo@shortly.dev` and look at the dashboard: totals, the 30-day chart and the most-opened links.
3. Create a link with **More options**: a click limit of 2 and a password. Open it three times.
4. Press **Details** on a link: switch the time range, export CSV, open the QR code.
5. In **Settings**, create an API key and call the API with it, following `/api/docs`.
6. Sign in as `admin@shortly.dev`, open **Admin**, and ban a link. Open it again.

### Commands

| Command                              | What it does                                                |
| ------------------------------------ | ----------------------------------------------------------- |
| `npm run dev`                        | Shared package, API, worker and client, all with reload     |
| `npm run build`                      | Builds every workspace in dependency order                  |
| `npm run typecheck`                  | Type-checks the whole monorepo, including scripts and tests |
| `npm run lint`                       | ESLint with type-aware rules                                |
| `npm run format`                     | Prettier over the repo                                      |
| `npm run docker:up` / `docker:down`  | Start or stop Postgres and Redis                            |
| `npm run docker:reset`               | **Destroys the volumes** and starts clean                   |
| `npm run db:seed -w @shortly/server` | Load the demo accounts and links                            |

If port 6379 is taken, run Redis elsewhere with `REDIS_PORT=6380 npm run docker:up` and set `REDIS_URL` (and `TEST_REDIS_URL` for tests) to match.

## Testing

```bash
npm run typecheck
npm run lint
npm test                    # unit tests, every workspace
npm run test:integration    # API against real Postgres and Redis (needs docker:up)
npm run test:e2e            # Playwright journeys in a real browser
npm run test:coverage:merged -w @shortly/server   # unit + integration coverage, merged and gated
```

On the current commit:

| Suite                           | Result                                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Server unit, Vitest             | 185 tests: hashing, tokens, cookies, short codes, SSRF guards, user agents and bots, validation                                        |
| Client unit, Vitest             | 28 tests: the API client, error handling, analytics series                                                                             |
| Integration, Vitest + Supertest | 107 tests against real Postgres and Redis: auth, links, redirects, analytics, admin, idempotency, rate limits                          |
| End to end, Playwright          | 13 journeys: shorten, sign up, sessions surviving reload, analytics, QR codes, protected links, account deletion, accessibility basics |
| CI                              | GitHub Actions runs lint, typecheck, every suite and the build on each push and pull request                                           |

## Deployment

Everything ships as Docker images: `server/Dockerfile` builds the API, worker and migration job from one image, and `client/Dockerfile` builds the React app into nginx.

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

That starts Postgres, Redis, the migration job, the API, the worker and nginx, in order, waiting on health checks between them. [`docs/DEPLOY.md`](docs/DEPLOY.md) covers a single server with Caddy for HTTPS, Railway, every production variable, and the proxy-hop setting that keeps rate limiting honest.

**On AWS Lightsail:** [`deploy/lightsail/README.md`](deploy/lightsail/README.md) is a tested, step-by-step guide for a $7 a month server. GitHub Actions publishes the images to GitHub Container Registry after CI passes on `main`, so the server only pulls them.

## Project structure

```text
packages/shared/          the API contract, compiled by both sides
└── src/
    ├── constants.ts      limits, base62 alphabet, reserved codes
    ├── schemas/          request and response schemas per feature
    └── types/            response envelope and error codes

server/                   Express API and background worker
├── src/
│   ├── config/env.ts     Zod-validated configuration: boots or exits
│   ├── app.ts            middleware and routes, no port (tests drive it in-process)
│   ├── server.ts         port binding and graceful shutdown
│   ├── middleware/       auth, validation, rate limits, headers, idempotency
│   ├── modules/          auth, urls, redirect, analytics, apiKeys, admin
│   ├── workers/          click worker and maintenance: their own process
│   ├── utils/            short codes, hashing, SSRF-safe fetch, geo, user agents
│   └── docs/openapi.ts   the published API documentation
├── prisma/               schema, migrations and the development seed
└── tests/                unit and integration suites

client/                   React single-page app
├── src/
│   ├── api/              typed client over the shared contract
│   ├── components/       design system, layout, chart
│   ├── pages/            landing, auth, dashboard, link detail, settings, admin
│   └── lib/              formatting and analytics series helpers
└── nginx.conf            SPA, API proxy and security headers

e2e/                      Playwright journeys against the real stack
docs/                     design document, deployment guide, build notes
docker-compose.yml        Postgres and Redis for development
docker-compose.prod.yml   the full production stack
```

## Status and roadmap

| Area                                                            | State                                                                                           |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Shortening, aliases, expiry, click limits, passwords            | Done                                                                                            |
| Redirect path with caching and exact click caps                 | Done                                                                                            |
| Asynchronous analytics, bot filtering, CSV export               | Done                                                                                            |
| Accounts, rotating sessions, API keys, data export and deletion | Done                                                                                            |
| Admin console and moderation                                    | Done                                                                                            |
| Docker images, production Compose stack, CI                     | Done                                                                                            |
| Public deployment                                               | In progress, following [`docs/DEPLOY.md`](docs/DEPLOY.md)                                       |
| City-level analytics                                            | Needs an edge that sends a city header, such as Cloudflare; otherwise "Unknown"                 |
| Admin search at large scale                                     | Planned: a trigram index before the link table grows large                                      |
| Analytics at 100x volume                                        | Planned: monthly partitions with daily rollups, described in [`docs/DESIGN.md`](docs/DESIGN.md) |

[`docs/DESIGN.md`](docs/DESIGN.md) has the capacity math, the trade-off behind each decision, every known limitation with its migration path, and what changes at 100 times the traffic.

## Ground rules for contributors

- **Commits follow [Conventional Commits](https://www.conventionalcommits.org)**, checked by commitlint. Pre-commit runs ESLint and Prettier on staged files.
- **Only `config/env.ts` reads `process.env`.** The whole configuration surface stays auditable in one file.
- **The contract changes in `packages/shared` first.** Both sides compile against it.
- **Comments explain why, not what.** Non-obvious decisions such as TTLs, retry bounds and guard order carry their reasoning inline.
- **Never commit `.env`** or any secret. Copy `.env.example`.

## Author

[Charanjeet Singh](https://github.com/SinghCharanjeet11)

Released under the MIT licence.
