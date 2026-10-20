# Shortly — System Design

> `WORKFLOW.md` records **what** we agreed to build and in what order. This document
> records **why the system is shaped the way it is**, what each decision cost, and what
> would have to change to run it a hundred times larger.
>
> Where the code says "noted in `docs/DESIGN.md`", this is the note. Every one of those
> references is answered in §8.

---

## 1. The one fact everything follows from

A short link is **created once and opened many times** — roughly 100:1 in every published
figure for this class of service.

That single ratio dictates the entire architecture. If reads and writes were balanced, most
of what follows would be over-engineering. Because they are not, the design optimises the
read path relentlessly and accepts extra work on the write path to do it:

| Consequence                                 | Where it shows up                                            |
| ------------------------------------------- | ------------------------------------------------------------ |
| The redirect must not touch Postgres        | Redis cache with negative caching (`url.cache.ts`)           |
| The redirect must not wait on a write       | BullMQ queue drained by a separate process                   |
| The redirect must not be cached forever     | 302, never 301                                               |
| Writes may do extra work to keep reads fast | Cache invalidation on every update, denormalised click count |

Everything below is a consequence of that table, not an independent choice.

---

## 2. Capacity, and what it justifies

```
Writes (new links)   1,000,000 / day      ~12 writes/sec
Reads  (redirects)   100:1                ~1,160 redirects/sec, peak ~3,500
Row size (urls)      ~500 bytes
Storage (5 years)    500B x 1M x 365 x 5  ~912 GB
```

**Short code length.** Base62 over `[A-Za-z0-9]`:

| Length | Key space     | Headroom at 1M links/day |
| ------ | ------------- | ------------------------ |
| 6      | 56.8 billion  | ~155 years               |
| **7**  | 3.52 trillion | **~9,600 years**         |
| 8      | 218 trillion  | effectively unlimited    |

Seven is the choice. At 1 billion stored links the per-insert collision probability is about
0.03% — rare enough that a bounded retry on the unique constraint handles it for free, and
common enough that pretending it cannot happen would be wrong.

**What the numbers actually buy.** 1,160 reads/sec against Postgres would need connection
pooling, read replicas and careful index tuning. The same load against Redis is unremarkable —
a single instance handles it with a rounding error of CPU. The cache is not a micro-optimisation;
it is what makes the target achievable on modest hardware at all.

**Cache sizing.** Classic 80/20: cache the hot 20% of daily reads. `20M x ~200 bytes ~= 4 GB`
at full scale, a few hundred MB in development.

---

## 3. Short-code generation — four strategies, one interface

This is the classic interview question, so it is built as a swappable interface
(`utils/shortCode/types.ts`) rather than a hardcoded function. `SHORT_CODE_STRATEGY` selects
one at boot.

| Strategy                     | Mechanism                                   | Why not the default                                                                                                        |
| ---------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Random base62** _(in use)_ | CSPRNG over the alphabet, retry on conflict | —                                                                                                                          |
| Hash truncation              | `sha256(url + salt)`, first 7 chars         | Deduplicates identical URLs — which **leaks** that two users shortened the same link, and makes per-user expiry impossible |
| Counter + base62             | Encode a monotonic id                       | **Sequentially enumerable.** `/aB3xK9p` implies `/aB3xK9q` exists. Anyone can walk the entire corpus                       |
| Key Generation Service       | Pre-generate keys, instances claim blocks   | Zero collisions and zero contention, at the cost of a second service, its own storage, and a new failure mode              |

**Why random wins here.** Unguessable by construction, stateless (any replica can generate
without coordination), and the only cost is a collision probability the database already
detects for us via `UNIQUE(short_code)`. The retry bound is 5: at a 0.03% collision rate, five
consecutive failures has a probability around 2.4e-18. If it ever happens, something is
genuinely wrong — a truncated alphabet, a broken RNG — and failing loudly is correct.

`utils/base62.ts` exists to support the counter strategy even though it is not the default,
because the interface is only an honest abstraction if more than one implementation fits it.

**At 100x.** Random still holds. The key space is the reason 7 characters were chosen over 6:
at 100x write volume the collision rate rises, but 3.52 trillion codes against even 100 billion
stored links keeps retries rare. A KGS becomes worth its complexity only if write volume grows
enough that retry latency shows up in the p99 — which the math says is a long way off.

---

## 4. The redirect path, decision by decision

### Why 302 and not 301

A 301 is cached by the browser **indefinitely**. The user would never reach us again, which
means:

- analytics silently stop recording after the first visit,
- disabling a link does nothing for anyone who has already followed it,
- editing a destination is impossible.

301 is marginally faster for the user and destroys three product features. The trade is not close.

### Why negative results are cached

Scanners walk random short codes continuously. Without negative caching every one of those is a
Postgres query, and an attacker sets our database load for free. A single-character sentinel with
a 60-second TTL absorbs the entire pattern.

The TTL is a genuine tension: too long and a newly created link appears broken to anyone who
probed the code first; too short and scanner traffic reaches Postgres again. Sixty seconds is
short enough that the race is a curiosity rather than a support ticket.

### Why the cache TTL is clamped to the link's own expiry

A link expiring in 60 seconds must not sit cached for the full hour. The cache must never outlive
the thing it caches — otherwise expiry becomes advisory.

### Why click caps still work with caching

Naively, a cached `clickCount` goes stale on the very next redirect, so capped links could not be
cached at all. The fix is a Redis delta counter (`clickCounter.ts`): Postgres holds the count as
of the last flush, Redis holds the unflushed remainder, and the cap is evaluated against the sum
atomically. Capped links get the same cache benefit as everything else, and the cap stays exact.

### Why the password check is last

Guard order is a security property, not style. Every earlier guard (inactive, expired, cap
reached) describes a link that is finished **for everyone**, so revealing it costs nothing.
Checking the password first would turn the prompt into an oracle: an attacker could learn that a
protected link exists and is live purely from which error came back.

---

## 5. Asynchronous analytics

The redirect enqueues a click event and responds. A separate worker process drains the queue and
writes batched inserts.

**Why a separate process and not a background task in the API.** Sharing a process shares an
event loop. A slow batch insert would add latency to concurrent redirects, and an analytics bug
that crashed the process would take redirects down with it. Separation makes the failure domain
match the priority: if analytics dies, links keep working.

**Why the queue is durable.** Redis runs with AOF persistence and `--maxmemory-policy noeviction`.
The cache is disposable; a queued click event that vanishes on restart is data loss. `allkeys-lru`
on the same instance would silently evict pending jobs — the kind of bug that produces "analytics
is a bit low sometimes" and nothing else.

**Trade-off accepted.** Analytics are eventually consistent. A dashboard refreshed the instant
after a click may not show it. For a metrics feature that is the correct trade; for the click
**cap**, which must be exact, the Redis counter above is what makes correctness possible without
a synchronous write.

**At 100x.** The `clicks` table is the growth driver — at 100x it gains ~100M rows/day. The plan
is partition by month (`clicked_at`), roll partitions older than 90 days into pre-aggregated
daily rollups, and serve dashboards from the rollups. The analytics queries are already always
scoped to one link and one time range, which is exactly the access pattern partition pruning
rewards.

---

## 6. Security decisions

### SSRF is the real vulnerability in a URL shortener

A shortener accepts a URL from an anonymous user and, in several places, fetches it. That makes
it a general-purpose request proxy sitting inside your network unless it is stopped.

`utils/urlValidator.ts` therefore:

1. rejects any scheme other than `http`/`https`,
2. blocks a hostname denylist (`localhost`, `.internal`, `.localhost`),
3. **resolves DNS and checks every returned address** against private ranges — `10/8`,
   `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `::1`, and IPv4-mapped IPv6 forms.

Step 3 is the one usually missed. A hostname denylist alone is defeated by any attacker-controlled
domain with an `A` record pointing at `169.254.169.254` — the cloud metadata endpoint, which on
an unprotected instance hands out credentials.

**DNS rebinding, and how the preview fetcher closes it.** Validation resolves at creation time;
a later fetch re-resolves, and an attacker controlling DNS can make the second answer
`127.0.0.1`. Link previews are the first feature that fetches a destination, so they landed with
the fix rather than before it: `utils/safeFetch.ts` opens every socket through a custom `lookup`
that resolves the name and **refuses the connection if any returned address is private**. The
address that passed the check is the address dialled — there is no second resolution to race.
Every redirect hop is re-validated the same way (a public page answering
`302 → http://169.254.169.254/` is the other classic route in), sockets are never pooled, and the
fetch is capped at 5 seconds, 256 KB decompressed, three redirects, HTML only. A refusal is logged
as a security event and deliberately **not retried**, since retrying is what an attacker timing a
DNS flip would want.

Previews run only for signed-in links. Anonymous creates would otherwise let any visitor make the
server request arbitrary URLs at the anonymous rate limit, for titles nobody ever sees. Favicons
are deliberately not fetched: rendering a third-party image in the dashboard would report each
dashboard viewer's IP to the destination site and require opening the SPA's `img-src` to the
whole internet.

### Why argon2id over bcrypt

Memory-hard. bcrypt is CPU-hard only, so a GPU or ASIC attacker parallelises it cheaply; argon2id
forces memory per guess, which is what actually limits parallelism.

### Why refresh tokens rotate, and what that detects

Every refresh revokes the old token and issues a new one, chained via `replaced_by_id`. If an
**already-revoked** token is ever presented, that means two parties hold the same token — a theft
and a replay. The whole chain is revoked and the user is forced to re-login.

Rotation without this detection is mostly theatre. The chain is the point.

### Accepted trade-off: stateless authorisation is briefly stale

Role changes and account deletions take effect on the next access token, up to 15 minutes later.
The alternative — checking the database on every request — reintroduces exactly the coupling the
architecture exists to avoid. The short TTL is the mitigation, and it is why the admin integration
tests must re-login after promoting a user.

### Why the admin routes reject API keys

An API key is long-lived, pasted into scripts and CI config, and rarely rotated. Platform-wide
moderation is not something a leaked key should reach, so those routes require an interactive
session (`sessionOnly`). Same reasoning already protects key management itself: a key that could
mint further keys would make revocation useless.

### Privacy

Raw IPs are never written. They are hashed with a server-side pepper **at capture time**, in the
request handler, so no raw address enters the queue or reaches disk. Hashing alone would be
reversible by brute force — the IPv4 space is only ~4 billion values — which is why the pepper,
not the hash, is what makes the claim true.

---

## 7. Idempotency

A client POSTs a link, the response is lost to a timeout, the client retries, and now two links
exist where the user sees one. Nothing errors: both requests genuinely succeeded.

Retrying is correct client behaviour, so the fix belongs on the server. `Idempotency-Key` claims a
Redis key with `SET NX` — atomic, so two simultaneous retries cannot both proceed — and the stored
response is replayed for 24 hours.

Four cases, and the fourth is the one implementations get wrong:

| Situation                          | Response                   |
| ---------------------------------- | -------------------------- |
| Key unseen                         | Claim, run, store          |
| Key seen, same body, completed     | Replay the stored response |
| Key seen, same body, still running | 409 — retry shortly        |
| Key seen, **different** body       | 422 — refuse               |

Replaying a stored response for a different body would return a link pointing at the wrong
destination; honouring the new body voids the guarantee entirely. Neither is defensible, so it is
an error.

**Two details that matter.** The Redis key is scoped to the caller — the key is client-chosen, so
without a scope segment a guessed UUID would hand one user another's stored response. And failed
responses are **not** stored: persisting a 4xx would make a client's typo permanent for 24 hours,
so they would fix the URL, retry with the same key, and receive the original error forever.

**Why Redis rather than a table.** These records are worthless after hours and Redis expires them
without a sweeper job. The cost is that a Redis flush loses in-flight guarantees; the window is
minutes and the failure mode is a duplicate link, not corruption.

---

## 8. Known limitations and the deferred work

Every item the code defers to this document, with the actual answer.

| #   | Limitation                                                                           | Where                                      | The migration path                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Offset pagination degrades on deep pages** — the database still scans skipped rows | `common.schema.ts`                         | Correct today because the dashboard lists one user's bounded set. If a listing ever goes global, move to cursor pagination keyed on `(created_at, id)`; the index already sorts that way                                                                                    |
| 2   | **Search is an ILIKE scan**                                                          | `url.repository.ts`, `admin.repository.ts` | Fine for one user's links; the admin listing scans the whole table. Add a GIN trigram index (`pg_trgm`) on `original_url` and `title` before that listing meets real volume                                                                                                 |
| 3   | ~~DNS rebinding between validation and fetch~~ — **resolved**                        | `safeFetch.ts`                             | Addresses are checked at connect time by a pinned `lookup`, on every redirect hop. See §6                                                                                                                                                                                   |
| 4   | ~~Maintenance runs on a plain interval~~ — **resolved**                              | `taskWorker.ts`                            | Now a BullMQ job scheduler on its own `tasks` queue: one execution per interval however many worker replicas run, upserted idempotently by each on boot                                                                                                                     |
| 5   | ~~Coverage thresholds look low~~ — **resolved**                                      | `scripts/merge-coverage.mjs`               | Each suite writes its own report; `npm run test:coverage:merged` merges them and gates on the union (~87% lines overall, ~93% on services). The unit gate stays, scoped to the pure logic it can see                                                                        |
| 6   | **Analytics are eventually consistent**                                              | queue design                               | Intentional. The click _cap_ is exact via the Redis counter; the _dashboard_ is not, which is the right trade                                                                                                                                                               |
| 7   | **Partial index on `expires_at` not expressible in Prisma**                          | `schema.prisma`                            | Declared as a plain index. `WHERE expires_at IS NOT NULL` would be narrower — apply as raw SQL in a migration when the table justifies it                                                                                                                                   |
| 8   | **City needs an edge that sends it**                                                 | `utils/geo.ts`                             | Read from `cf-ipcity`, `x-vercel-ip-city` or `cloudfront-viewer-city`. Behind a plain load balancer (Railway, a bare VM) every click is "Unknown" — put Cloudflare in front with "Add visitor location headers" enabled, or implement `resolveCity` against a GeoIP dataset |
| 9   | **Visiting a protected link costs a click before the password is entered**           | `redirect.controller.ts`                   | The cap is checked (and counted) before the password, so the guard order cannot become an oracle. A correct unlock counts again. Fixing it means reserving the click and confirming it on unlock — worth doing only if capped _and_ protected links become common           |

---

## 9. What changes at 100x

Roughly 116,000 redirects/sec, 1.2M new links/day.

1. **Edge redirects.** The hot path is a key-value lookup returning a 302. Move it to an edge
   worker (Cloudflare Workers, Lambda@Edge) with the mapping replicated to edge KV. Redirects
   then never reach origin at all, and latency becomes a function of the user's distance to the
   nearest PoP rather than to our region.
2. **Read replicas** for the remaining Postgres reads, with writes to the primary. The redirect
   already tolerates staleness on a cache miss, so replica lag is acceptable there.
3. **Partition `clicks` by month**, roll old partitions into daily aggregates (see §5).
4. **Separate the Redis roles.** Cache, rate limiter and queue currently share one instance
   because their needs are compatible at this scale. They are not at 100x: the queue needs
   `noeviction` and durability, the cache wants `allkeys-lru` and none. Split them.
5. **Shard by short code** if a single Postgres primary stops absorbing writes. The code is a
   natural shard key — uniformly distributed by construction, and every redirect already knows it.
6. **KGS** only if retry latency reaches the p99 (see §3).

The order matters: 1 and 3 buy the most and cost the least. Sharding is last because it is
irreversible in practice.

---

## 10. What I would do differently

Honest notes, not a victory lap.

- **The shared package should have built on install from the start.** Its types come from
  `dist/`, which is gitignored, so a fresh clone failed `lint` and `test` until something built it.
  A root `postinstall` (`scripts/build-shared.mjs`) now does, skipping itself in Docker dependency
  layers and production installs where it cannot run.
- **`city` sat in the schema, never populated, for most of the build.** It is now read from the
  same edge headers as country (see `utils/geo.ts`), validated and length-capped because a header
  is attacker-controlled input that ends up rendered in a dashboard. A schema that promises data
  it never holds is a small lie that outlives everyone who knew about it; it should have been
  filled or dropped the day it was added.
- **Two features were broken in the browser while every test passed.** QR images and CSV export
  pointed `<img src>` and `<a href>` at endpoints that need the bearer token, which browsers never
  attach to either, so users got a broken image and a downloaded error envelope. And a visitor
  opening a password-protected link received raw JSON with no way to reach the unlock page. The
  API tests were right — the endpoints worked — and nothing exercised them the way a browser
  does. Both are now fetched through the authenticated client, protected links redirect browsers
  to `/unlock/:code`, and the E2E suite asserts that the QR image actually _decodes_, because a
  visibility check passes against a broken-image icon.
- **Integration coverage was uneven, and the gap was in exactly the wrong place.** Auth and links
  had suites from the start; QR, bulk create, API keys, expiry, click caps, password protection and
  CSV export had only unit tests of their schemas and helpers — which prove the _shape_ is right
  and nothing about whether the feature works. That mattered because every one of those features
  changes what the redirect path does, and the redirect path reads through a cache: a password set
  on an already-cached link, a cap evaluated against a stale count. None of those can fail in a
  unit test, and all of them are the realistic way each feature breaks. They now have integration
  tests (`features.test.ts`), which is the pattern anything touching the redirect should follow
  from the start.
- **Bulk create is not transactional.** Partial success is deliberate and documented, but the
  response shape makes reconciliation the client's problem. An idempotency key now makes retrying
  safe, which is most of the value a transaction would have provided.
