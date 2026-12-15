# Deploying Shortly

Two routes, both verified against this repository: a single server running
`docker-compose.prod.yml`, or a platform such as Railway that builds each
Dockerfile as its own service. Read **Before you start** whichever you pick.

**On AWS Lightsail?** Follow [`deploy/lightsail/README.md`](../deploy/lightsail/README.md): a tested, step-by-step guide using prebuilt images and Caddy for HTTPS.

---

## Before you start

**One origin, always.** The browser must reach the SPA and the API on the same
origin. The refresh token lives in a `SameSite=Strict` cookie scoped to the API;
serve the app from `app.example.com` and the API from `api.example.com` and every
page reload signs the user out. The `client` image already does this: its nginx
serves the SPA and proxies `/api/`, `/health`, `/ready` and every short code to the
API. Point your domain at the `client` service only; the API never needs a
public address.

**HTTPS is required in production.** `NODE_ENV=production` sets the `Secure` flag
on the session cookie, which browsers drop over plain HTTP. (`localhost` is the
one exception, which is why a local production smoke test works.)

**Secrets.** Generate each one fresh and never reuse the development values:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

| Variable                   | Value                               | Notes                                                                      |
| -------------------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| `BASE_URL`                 | `https://your-domain`               | Every short link is built from it. No trailing slash.                      |
| `CLIENT_URL`               | same as `BASE_URL`                  | The CORS allowlist. Defaults to `BASE_URL` in compose.                     |
| `JWT_ACCESS_SECRET`        | random, 48 bytes                    | Must differ from the refresh secret: nothing checks this for you.          |
| `JWT_REFRESH_SECRET`       | random, 48 bytes                    |                                                                            |
| `IP_HASH_PEPPER`           | random, 48 bytes                    | Changing it later splits "unique visitors" counts at the change.           |
| `POSTGRES_PASSWORD`        | random                              | Compose only. Applied **once**, when the database volume is first created. |
| `TRUST_PROXY_HOPS`         | `1`, or `2` behind a TLS terminator | The number of proxies in front of the API. See below.                      |
| `SSRF_ALLOW_PRIVATE_HOSTS` | `false`                             | Keep it false in production.                                               |

**`TRUST_PROXY_HOPS` must equal the real number of proxies.** The bundled nginx is
one. A TLS terminator in front of it (Caddy, a cloud load balancer, a platform's
edge) makes two. Too low and every visitor appears to come from the proxy, so one
person can exhaust the per-IP rate limits for everyone. Too high and a client can
forge `X-Forwarded-For` to dodge them.

**Redis must not evict.** BullMQ keeps queued clicks in Redis. An evicting
`maxmemory-policy` silently drops them. The compose Redis is configured with
`noeviction`; on a managed Redis, set it yourself. The worker logs an error at
boot if it finds another policy.

---

## Route A: one server with Docker Compose

Any VM with Docker 24+ and 1 GB of RAM or more.

```bash
git clone <your fork> shortly && cd shortly
cp .env.example .env.prod      # then fill in the table above
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

Compose runs Postgres, Redis, a one-shot `migrate` job, the API, the click
worker and the `client` nginx, in that order, and waits on health checks
between them. The site listens on `HTTP_PORT` (default 80).

Put a TLS terminator in front. With Caddy on the same host, this is the whole
config (set `HTTP_PORT=8080` and `TRUST_PROXY_HOPS=2`):

```caddyfile
your-domain {
    reverse_proxy localhost:8080
}
```

Check it:

```bash
curl https://your-domain/health   # {"status":"ok",...}
curl https://your-domain/ready    # {"status":"ready","checks":{"database":true,"cache":true}}
```

Then in a browser: create an account, shorten a link, reload the page (you stay
signed in), open the short link.

**Upgrading:** `git pull`, then the same `up -d --build`. The `migrate` job
applies new migrations before the API starts.

**If `migrate` fails with `P1000: Authentication failed`,** the Postgres volume
was created earlier with a different `POSTGRES_PASSWORD`. Postgres reads that
variable only when it initialises an empty volume. Either put back the original
password, or, if the data is disposable, remove the volume
(`docker compose -f docker-compose.prod.yml down -v`) and start again.

---

## Route B: Railway (or any platform that builds a Dockerfile per service)

Create one project with these services. Every service builds from the
repository root.

| Service   | Source              | Settings                                                                                                |
| --------- | ------------------- | ------------------------------------------------------------------------------------------------------- |
| Postgres  | Railway's Postgres  |                                                                                                         |
| Redis     | Railway's Redis     | Set `maxmemory-policy noeviction`.                                                                      |
| `migrate` | `server/Dockerfile` | Build arg `SHORTLY_TARGET=migrate`. Run it before each API deploy (a pre-deploy command, or a one-off). |
| `api`     | `server/Dockerfile` | Private networking only. `PORT=4000`.                                                                   |
| `worker`  | `server/Dockerfile` | `SHORTLY_ENTRY=dist/workers/clickWorker.js`. No port.                                                   |
| `client`  | `client/Dockerfile` | The only public service. `API_UPSTREAM=api.railway.internal:4000`. Attach your domain here.             |

Give `api`, `worker` and `migrate` the shared variables: `DATABASE_URL` and
`REDIS_URL` (reference the database services), `NODE_ENV=production`,
`BASE_URL`, `CLIENT_URL`, the three secrets, and `TRUST_PROXY_HOPS=2` (Railway's
edge plus the `client` nginx).

---

## What was verified on 2026-12-15

- All four production images build (`docker compose -f docker-compose.prod.yml build`).
- On a fresh stack: `/health` 200, `/ready` reports database and cache up, the SPA
  routes and static files serve with the CSP and `X-Frame-Options` headers.
- In a browser against that stack: registering, creating a link, reloading with
  the session intact, and the short link answering `302` with the right
  `Location`.
- `npm run typecheck`, `lint`, `format:check`, `test` (209 unit tests),
  `test:integration` (106), `build`, and the Playwright journeys (13) all pass.
