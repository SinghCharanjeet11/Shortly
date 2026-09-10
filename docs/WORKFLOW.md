# Shortly — Project Workflow & Architecture Plan

> A production-grade URL shortener. This document is the single source of truth for
> **what** we are building, **why** each decision was made, and **in what order** we build it.
> Nothing is coded until this plan is approved.

---

## 1. Product Definition

**Shortly** turns long URLs into short, shareable, trackable links.

### 1.1 Core user stories

| #   | As a...   | I want to...                                   | So that...                          |
| --- | --------- | ---------------------------------------------- | ----------------------------------- |
| 1   | Visitor   | paste a long URL and get a short one instantly | I can share it without signing up   |
| 2   | Anyone    | open a short link and land on the destination  | the link actually works             |
| 3   | User      | register / log in                              | my links are saved to my account    |
| 4   | User      | pick a custom alias (`shortly.io/my-resume`)   | the link is memorable & branded     |
| 5   | User      | see all my links in a dashboard                | I can manage them in one place      |
| 6   | User      | edit / disable / delete a link                 | I can fix or kill a bad link        |
| 7   | User      | set an expiry date or max click count          | temporary campaigns auto-expire     |
| 8   | User      | password-protect a link                        | only intended people can open it    |
| 9   | User      | see click analytics (time, geo, device, ref)   | I can measure my campaign           |
| 10  | User      | download a QR code for a link                  | I can use it in print / offline     |
| 11  | Developer | call the API with an API key                   | I can integrate Shortly into my app |
| 12  | Admin     | see system-wide stats, ban abusive links       | the platform stays healthy          |

### 1.2 Non-functional requirements (the part interviewers actually probe)

| Requirement      | Target                                                        |
| ---------------- | ------------------------------------------------------------- |
| Redirect latency | p95 < 50 ms (cache hit path must not touch Postgres)          |
| Availability     | Redirect path stays up even if analytics/queue is down        |
| Read:Write ratio | ~100:1 — the system is **read-optimised** by design           |
| Durability       | A created link is never silently lost; DB is source of truth  |
| Security         | No SSRF, no open-redirect abuse, no enumeration of user links |
| Privacy          | IPs are hashed, never stored raw (GDPR-minded)                |
| Observability    | Structured logs + request IDs + health/readiness + metrics    |

### 1.3 Explicitly out of scope (v1)

Team workspaces, billing/subscriptions, A/B split-testing links, deep-link/mobile app routing,
custom domains with automated TLS. _(Custom domains are listed as a stretch goal in §10.)_

---

## 2. Capacity Estimation (the system-design section)

Assume moderate scale so our choices are justified, not arbitrary:

```
Writes (new links)      : 1,000,000 / day   →  ~12 writes/sec
Reads  (redirects)      : 100:1 ratio       →  ~1,160 redirects/sec  (peak ~3,500)
Row size (urls)         : ~500 bytes
Storage (5 years)       : 500B × 1M × 365 × 5  ≈  912 GB
```

**Short-code length:** base62 alphabet `[A-Za-z0-9]`.

| Length | Key space         | Years of headroom at 1M links/day |
| ------ | ----------------- | --------------------------------- |
| 6      | 56.8 billion      | ~155 years                        |
| **7**  | **3.52 trillion** | **~9,600 years**                  |
| 8      | 218 trillion      | effectively unlimited             |

→ **We use 7 characters.** With 1 billion stored links, the per-insert random collision
probability is ~0.03%, which a bounded retry on the DB unique constraint handles for free.

**Cache sizing:** classic 80/20 — cache the hot 20% of daily reads.
`20M redirects × ~200 bytes ≈ 4 GB` of Redis at full scale; a few hundred MB in dev.

---

## 3. Tech Stack (with the _why_)

| Layer        | Choice                                       | Why this over the alternative                                                                    |
| ------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Language     | **TypeScript** (front + back)                | Compile-time safety; one language across the stack; types shared via a workspace package         |
| Runtime      | **Node.js 22 LTS**                           | Event-loop model fits an I/O-bound redirect service perfectly                                    |
| API          | **Express 5**                                | Chosen over NestJS: _we_ build the layering, so every architectural choice is ours to explain    |
| Database     | **PostgreSQL 16**                            | Relational data (users→links→clicks), real constraints, transactions, partial indexes            |
| ORM          | **Prisma**                                   | Type-safe queries, first-class migrations, readable schema file                                  |
| Cache/Queue  | **Redis 7** (+ **BullMQ**)                   | Sub-ms lookups, atomic rate-limit counters, and a durable job queue — one dependency, three jobs |
| Validation   | **Zod**                                      | One schema → runtime validation **and** static type; shared with the frontend                    |
| Auth         | **JWT access + rotating refresh (httpOnly)** | Stateless & horizontally scalable; rotation limits blast radius of a stolen token                |
| Logging      | **Pino**                                     | Structured JSON logs, low overhead, correlates by request ID                                     |
| Frontend     | **React 19 + Vite**                          | Fast HMR, tiny build, industry standard                                                          |
| Styling      | **Tailwind CSS + shadcn/ui**                 | Accessible components we own the source of; no heavyweight UI dependency                         |
| Server state | **TanStack Query**                           | Caching, retries, invalidation — removes hand-rolled loading/error state                         |
| Testing      | **Vitest + Supertest + Playwright**          | Unit → integration → E2E; same runner for client and server                                      |
| Container    | **Docker + docker-compose**                  | One command brings up Postgres + Redis + API + worker                                            |
| CI/CD        | **GitHub Actions**                           | Lint → typecheck → test → build → deploy on every PR                                             |

### 3.1 Repository layout — npm workspaces monorepo

```
Shortly/
├─ client/                 # React frontend
├─ server/                 # Express API + background worker
├─ packages/shared/        # Zod schemas + TS types shared by BOTH sides
├─ docs/                   # WORKFLOW.md, DESIGN.md, API.md
├─ .github/workflows/      # CI pipelines
├─ docker-compose.yml
└─ package.json            # workspace root
```

> **Why `packages/shared` matters:** the request/response contract is defined **once** as a Zod
> schema. The server validates with it; the client infers its TypeScript types from it. A backend
> field rename becomes a **compile error** in the frontend instead of a runtime bug. This single
> decision is one of the strongest talking points in the whole project.

---

## 4. System Architecture

### 4.1 Component diagram

```mermaid
flowchart LR
    U[Browser / API client] --> LB[Nginx / Platform LB]
    LB --> API[Express API<br/>stateless, N replicas]

    API -->|hot lookup, rate limits| R[(Redis)]
    API -->|source of truth| PG[(PostgreSQL)]
    API -->|fire-and-forget click event| Q[[BullMQ queue]]

    Q --> W[Analytics Worker<br/>separate process]
    W -->|batched INSERT| PG
    W --> R

    CRON[Scheduled jobs<br/>expiry sweep, counter flush] --> PG
    CRON --> R
```

**Key architectural rule:** the API process and the worker process are **separate**. If analytics
ingestion falls over or backs up, redirects keep serving. That isolation is deliberate.

### 4.2 The redirect hot path (the most important flow in the app)

```mermaid
sequenceDiagram
    participant C as Client
    participant A as API
    participant R as Redis
    participant P as Postgres
    participant Q as Queue

    C->>A: GET /aB3xK9p
    A->>R: GET url:aB3xK9p
    alt Cache HIT
        R-->>A: { originalUrl, flags }
    else Cache MISS
        A->>P: SELECT ... WHERE short_code = $1
        P-->>A: row (or null)
        A->>R: SETEX url:aB3xK9p (TTL 1h)
    end
    A->>A: Guard: active? expired? click cap? password?
    A-)Q: enqueue click event (non-blocking)
    A-->>C: 302 Location: https://original...
    Q->>Q: worker batches + writes to clicks table
```

Rules that fall out of this design:

- **The redirect never awaits an analytics write.** Enqueue and respond.
- **Negative results are cached too** (short TTL, ~60 s) so bots scanning random codes can't hammer Postgres.
- **Cache is invalidated on write** — any update/delete of a link `DEL`s its Redis key.
- **302, not 301.** A 301 is cached by the browser forever, which would permanently kill our analytics and make the link un-editable.

### 4.3 Short-code generation — a pluggable strategy

This is _the_ classic interview question, so we build it as a swappable interface rather than
hardcoding one approach:

```ts
interface ShortCodeGenerator {
  generate(): Promise<string>;
}
```

| Strategy                        | How it works                                         | Pros                            | Cons                                        |
| ------------------------------- | ---------------------------------------------------- | ------------------------------- | ------------------------------------------- |
| **Random base62 (our default)** | nanoid over `[A-Za-z0-9]`, unique constraint + retry | Simple, stateless, unguessable  | Tiny collision chance (handled by retry)    |
| Hash truncation                 | `sha256(url + salt)` → first 7 base62 chars          | Deduplicates identical URLs     | Collisions need probing; leaks URL equality |
| Counter + base62                | Encode a monotonic ID                                | Zero collisions                 | **Sequentially enumerable** = privacy leak  |
| Key Generation Service (KGS)    | Pre-generate keys, instances claim blocks            | Zero collision, zero contention | Extra service + operational complexity      |

→ **Default: random base62 with a bounded retry (max 5 attempts).** The other implementations are
documented in `docs/DESIGN.md` so the trade-off can be discussed, and the interface means swapping
is a one-line config change.

### 4.4 Request pipeline (layered architecture)

```
Route → requestId → helmet/cors → rateLimit → validate(Zod) → authenticate → authorize
      → Controller (HTTP in/out only)
      → Service   (business rules — the only layer with logic)
      → Repository(Prisma queries — the only layer that knows about the DB)
      → PostgreSQL
                         ↘ errors bubble to a single centralized errorHandler
```

Each layer has exactly one job. The service layer is pure business logic with no `req`/`res`,
which makes it unit-testable without spinning up a server.

---

## 5. Data Model

```mermaid
erDiagram
    USERS ||--o{ URLS : owns
    USERS ||--o{ API_KEYS : has
    USERS ||--o{ REFRESH_TOKENS : has
    URLS  ||--o{ CLICKS : receives
```

### `users`

| Column                  | Type          | Notes                               |
| ----------------------- | ------------- | ----------------------------------- |
| id                      | uuid PK       |                                     |
| email                   | citext UNIQUE | case-insensitive uniqueness         |
| password_hash           | text          | **argon2id** (stronger than bcrypt) |
| name                    | text          |                                     |
| role                    | enum          | `USER` \| `ADMIN`                   |
| email_verified          | boolean       |                                     |
| created_at / updated_at | timestamptz   |                                     |

### `urls`

| Column        | Type             | Notes                                         |
| ------------- | ---------------- | --------------------------------------------- |
| id            | uuid PK          |                                               |
| short_code    | varchar(16) UQ   | **the hot lookup key** — unique B-tree index  |
| original_url  | text             | validated + normalised before insert          |
| user_id       | uuid FK NULL     | `NULL` = anonymous link                       |
| title         | text NULL        | scraped `og:title` for nicer dashboard rows   |
| password_hash | text NULL        | set ⇒ link is password-protected              |
| expires_at    | timestamptz NULL | partial index `WHERE expires_at IS NOT NULL`  |
| max_clicks    | int NULL         | auto-disable after N clicks                   |
| click_count   | bigint           | denormalised counter (flushed from Redis)     |
| is_active     | boolean          | soft disable without deleting                 |
| deleted_at    | timestamptz NULL | **soft delete** — preserves analytics history |

Indexes: `UNIQUE(short_code)`, `(user_id, created_at DESC)` for the dashboard,
partial index on `expires_at` so the expiry sweep never does a full scan.

### `clicks`

| Column                     | Type         | Notes                                         |
| -------------------------- | ------------ | --------------------------------------------- |
| id                         | bigserial PK |                                               |
| url_id                     | uuid FK      | index `(url_id, clicked_at DESC)`             |
| clicked_at                 | timestamptz  |                                               |
| ip_hash                    | text         | **SHA-256(ip + secret)** — never store raw IP |
| country / city             | text         | from GeoIP lookup                             |
| referrer                   | text NULL    |                                               |
| device_type / browser / os | text         | parsed from User-Agent                        |
| is_bot                     | boolean      | crawlers excluded from headline analytics     |

> At scale this table is the growth driver → documented plan to **partition by month** and roll old
> partitions into aggregate tables.

### `api_keys` · `refresh_tokens`

Both store **hashes only**, never the raw secret, plus `revoked_at`, `last_used_at`, and the
issuing `user_agent`/`ip` for session management.

---

## 6. API Surface

Versioned under `/api/v1`. The redirect deliberately lives at the **root** so links stay short.

### Auth

```
POST   /api/v1/auth/register        create account
POST   /api/v1/auth/login           → access token (body) + refresh token (httpOnly cookie)
POST   /api/v1/auth/refresh         rotate refresh token, issue new access token
POST   /api/v1/auth/logout          revoke refresh token
GET    /api/v1/auth/me              current user
```

### Links

```
POST   /api/v1/urls                 create (anonymous allowed, rate-limited harder)
GET    /api/v1/urls                 list mine — paginated, searchable, sortable
GET    /api/v1/urls/:id             details
PATCH  /api/v1/urls/:id             update alias / expiry / active / password
DELETE /api/v1/urls/:id             soft delete
GET    /api/v1/urls/:id/qr          QR code (PNG or SVG)
POST   /api/v1/urls/bulk            bulk create (max 100)
```

### Analytics

```
GET    /api/v1/analytics/overview            dashboard totals
GET    /api/v1/analytics/urls/:id            summary + click time-series
GET    /api/v1/analytics/urls/:id/referrers  top referrers
GET    /api/v1/analytics/urls/:id/geo        country/city breakdown
GET    /api/v1/analytics/urls/:id/devices    device / browser / OS split
GET    /api/v1/analytics/urls/:id/export     CSV export
```

### Redirect & ops

```
GET    /:code                       302 redirect  ← the hot path
POST   /:code/unlock                submit password for a protected link
GET    /health                      liveness  (process is up)
GET    /ready                       readiness (Postgres + Redis reachable)
GET    /metrics                     Prometheus format
GET    /api/docs                    Swagger UI from OpenAPI spec
```

### Uniform response envelope

Every endpoint returns the same shape, so the frontend has exactly one parser:

```jsonc
// success
{ "success": true,  "data": { ... }, "meta": { "page": 1, "total": 57 } }
// failure
{ "success": false, "error": { "code": "URL_NOT_FOUND", "message": "...", "details": [] },
  "requestId": "01J9..." }
```

`requestId` is echoed in logs — paste it from a bug report and find the exact request.

---

## 7. Security Design

| Threat                     | Mitigation                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SSRF via shortened URL** | Reject non-`http(s)` schemes; resolve DNS and **block private ranges** (10/8, 172.16/12, 192.168/16, 127/8, `::1`) and the cloud metadata IP `169.254.169.254` |
| Malicious / phishing links | Optional Google Safe Browsing check; admin blocklist; abuse-report endpoint                                                                                    |
| Alias squatting            | Reserved-word blocklist (`api`, `admin`, `login`, `health`, `docs`, `metrics`, …)                                                                              |
| Link enumeration           | Random (non-sequential) codes; ownership check on every management route                                                                                       |
| Credential stuffing        | argon2id hashing; per-IP + per-account login rate limits; generic auth error messages                                                                          |
| XSS                        | React auto-escaping; strict CSP via Helmet; no `dangerouslySetInnerHTML`                                                                                       |
| CSRF                       | `SameSite=Strict` refresh cookie; access token sent as a header, not a cookie                                                                                  |
| Injection                  | Prisma parameterised queries only — zero raw SQL string interpolation                                                                                          |
| DoS / scraping             | Redis sliding-window rate limits, tiered by identity (see below)                                                                                               |
| Secret leakage             | Zod-validated env at boot — the process **refuses to start** on a missing/invalid var                                                                          |
| PII exposure               | IPs hashed with a server-side pepper; account deletion cascades                                                                                                |

### Rate-limit tiers

| Identity       | Create links | Redirects | Auth attempts |
| -------------- | ------------ | --------- | ------------- |
| Anonymous (IP) | 10 / hour    | 1000 / hr | 5 / 15 min    |
| Authenticated  | 100 / hour   | unlimited | —             |
| API key        | configurable | unlimited | —             |

Implemented as a Redis sliding window (sorted set), returning standard
`X-RateLimit-Limit / Remaining / Reset` headers and `429` with `Retry-After`.

---

## 8. Build Phases

Each phase ends in a **working, committed, testable state**. We never leave the repo broken.

| Phase                  | Deliverable                                                                                                                           | Definition of done                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **0. Foundation**      | Monorepo, TS configs, ESLint + Prettier, Husky + lint-staged, commitlint, docker-compose (Postgres + Redis), Zod-validated env        | `docker compose up` boots; `npm run lint && npm run typecheck` pass                                        |
| **1. Data layer**      | Prisma schema, first migration, seed script, repository interfaces                                                                    | `npx prisma migrate dev` runs clean; seed populates demo data                                              |
| **2. MVP core**        | `POST /urls` + `GET /:code` — shorten & redirect, no auth. Error handler, response envelope, logger, base62 + SSRF-safe URL validator | End-to-end: paste URL via curl → get code → hit code → redirected. Unit tests on the generator & validator |
| **3. Auth**            | Register/login/refresh/logout/me, argon2id, JWT + rotating refresh cookie, `authenticate`/`authorize` middleware                      | Integration tests: full auth lifecycle incl. token rotation & revocation                                   |
| **4. Link management** | Full CRUD, ownership enforcement, custom aliases, pagination/search/sort, soft delete                                                 | 403 on another user's link is covered by a test                                                            |
| **5. Performance**     | Redis caching on the redirect path (+ negative caching + invalidation on write), tiered rate limiting                                 | Benchmark showing cache-hit p95 well under target; limiter tests                                           |
| **6. Analytics**       | BullMQ producer on redirect, worker with batched inserts, UA + GeoIP parsing, bot filtering, all analytics endpoints                  | Worker survives a restart without losing queued events                                                     |
| **7. Advanced**        | Expiry + click caps, password-protected links, QR codes, bulk create, API keys, scheduled expiry sweep, CSV export                    | Each feature has an integration test                                                                       |
| **8. Frontend**        | Landing/shorten, auth pages, dashboard, link detail + analytics charts, QR modal, password-unlock page, responsive + dark mode        | Lighthouse ≥ 90; keyboard-accessible; loading/error/empty states everywhere                                |
| **9. Quality**         | Vitest unit + Supertest integration + Playwright E2E, coverage gate, OpenAPI/Swagger, `README.md` + `DESIGN.md`                       | ≥ 80% coverage on services; CI green                                                                       |
| **10. Ship**           | Multi-stage Dockerfiles, GitHub Actions CI/CD, graceful shutdown, deployment (API + worker + Postgres + Redis; frontend on Vercel)    | Live public URL; `/health` and `/ready` green                                                              |

---

## 9. Testing Strategy

```
        /\        E2E (Playwright)  — few: signup → shorten → click → see analytics
       /  \
      /    \      Integration (Supertest + real Postgres/Redis in Docker) — API contracts
     /______\
    /        \    Unit (Vitest) — many: services, base62, URL validator, rate limiter
   /__________\
```

- Every bug we fix gets a regression test first.
- Integration tests run against **real** Postgres and Redis containers, not mocks — mocked
  databases hide the bugs that actually matter (constraint violations, transaction behaviour).

---

## 10. Additions I Recommend (beyond a standard URL shortener)

These are the features that move the project from "bootcamp assignment" to "I'd hire this person."

**Strongly recommended — these are the differentiators:**

1. **SSRF-safe URL validation** — the single most commonly missed real vulnerability in shorteners. Instant credibility in a security conversation.
2. **Async analytics via BullMQ** — proves you know not to block a hot path on a write.
3. **Pluggable code-generation strategy** — turns a one-line utility into a design-pattern discussion.
4. **`packages/shared` Zod contract** — one schema drives runtime validation _and_ frontend types.
5. **`docs/DESIGN.md`** — the written system-design doc (capacity math, trade-offs, "what I'd do at 100× scale"). Interviewers read this first.
6. **Idempotency keys on create** — a client retry after a network blip returns the same link instead of a duplicate. A genuinely senior touch.
7. **Structured logging + request-ID correlation + `/metrics`** — this is what "production-ready" concretely means.

**Recommended — strong product polish:** 8. Link preview scraping (`og:title`, favicon) so the dashboard shows real titles, not raw URLs. 9. Bot/crawler filtering so analytics reflect humans. 10. GDPR posture: hashed IPs, data export, hard account deletion. 11. UTM campaign builder in the create form. 12. CSV export of analytics.

**Stretch — only if we have runway:** 13. Custom domains (`links.yourbrand.com`) — the classic enterprise upsell. 14. Multi-region read replicas / edge redirect worker. 15. Team workspaces with shared links and roles.

---

## 11. Conventions

- **Commits:** Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`), enforced by commitlint.
- **Branches:** `main` (protected) ← `feat/<phase>-<slug>`. Every change lands via PR.
- **Comments:** _Why_, not _what_. Every module opens with a short header explaining its role in the architecture; non-obvious decisions (cache TTLs, retry bounds, index choices) carry an inline rationale. This is a hard requirement — the codebase must be readable top-to-bottom by someone seeing it for the first time.
- **Errors:** One `AppError` base class with typed subclasses (`NotFoundError`, `ValidationError`, `ForbiddenError`, `ConflictError`, `RateLimitError`). Controllers never build error responses by hand.
- **Config:** 100% env-driven, Zod-validated at boot. No magic numbers in business code.

---

## 12. Locked Decisions

Approved 2026-08-03:

1. **Backend framework** — **Express 5 + TypeScript.** We own the controller/service/repository layering ourselves; nothing architectural is hidden by the framework.
2. **Frontend scope** — **Full dashboard + analytics UI.** Landing, auth, link dashboard, analytics charts, QR modal, password-unlock. Responsive + dark mode.
3. **Environment** — **Docker Compose locally** (Postgres + Redis + API + worker), matching production exactly so integration tests run against real services.
4. **v1 feature set** — **all 7 differentiators from §10 are in scope**: SSRF-safe validation, async analytics queue, pluggable code strategy, shared Zod contract, `DESIGN.md`, idempotency keys, structured logging + `/metrics`. Items 8–12 (product polish) are stretch; 13–15 are deferred.

**Environment note:** Docker Desktop is not yet installed on the dev machine. Node 22.17 / npm 10.9 are present. Installing Docker Desktop is a Phase 0 prerequisite.

---

_Status: approved — building from Phase 0._
