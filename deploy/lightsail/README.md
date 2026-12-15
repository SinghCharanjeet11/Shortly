# Deploying Shortly on AWS Lightsail

One $7 a month Lightsail server runs the whole site: Postgres, Redis, the API, the worker, the website and Caddy for HTTPS. GitHub Actions builds the images, and the server only downloads them.

Everything in these steps was tested end to end with the same images and compose file: HTTPS, sign-up, sessions surviving a reload, redirects, click counting, the admin promotion command and blocking `/metrics`. The running stack used about 250 MB of memory.

**What you need:** an AWS account, about an hour, and a free [DuckDNS](https://www.duckdns.org) account for the web address (or a domain you own).

---

## Part 1. Publish the images (GitHub)

1. **Merge the pull request** that adds this folder. CI runs on `main`; when it passes, the **Publish images** workflow starts by itself.
2. Open **Actions → Publish images** and wait for three green jobs: `shortly-server`, `shortly-migrate` and `shortly-client` (about 5 minutes the first time).
3. **Let the server download them.** Your images are private by default. Choose one:
   - **Simplest:** make them public. On GitHub, open your profile → **Packages**. For each of the three packages: **Package settings → Danger Zone → Change visibility → Public**. The images contain the built app and no secrets (`.env` files are excluded from every build).
   - **Keep them private:** create a classic token at **Settings → Developer settings → Personal access tokens → Tokens (classic)** with only the `read:packages` scope (add `repo` too if the repository is private). You'll use it in Part 4.

## Part 2. Create the server (AWS Lightsail)

1. Open the [Lightsail console](https://lightsail.aws.amazon.com) → **Create instance**.
2. **Region:** the one closest to your visitors, for example **Mumbai (ap-south-1)** for India. (Mumbai plans include half the usual data transfer, 1 TB a month on this plan. That is far more than a project needs.)
3. **Platform:** Linux/Unix. **Blueprint:** OS Only → **Ubuntu 24.04 LTS**.
4. **Plan:** the **$7 USD** plan with a public IPv4 address: 1 GB RAM, 2 vCPUs, 40 GB SSD. Not the $5 plan; 512 MB is too small.
5. **Name** it `shortly` and press **Create instance**.
6. **Static IP:** open the instance → **Networking** → **Attach static IP** → create and attach one. It's free while attached. Note the address, for example `13.234.10.20`.
7. **Firewall:** on the same **Networking** tab, under IPv4 Firewall, press **Add rule** → Application **HTTPS** (TCP 443) → **Create**. You should now have SSH (22), HTTP (80) and HTTPS (443).

## Part 3. Get a web address (DuckDNS)

HTTPS needs a name, not a bare IP address, and the app's sign-in cookies only work over HTTPS.

1. Sign in at [duckdns.org](https://www.duckdns.org).
2. Add a subdomain, for example `shortly-charan` → it becomes `shortly-charan.duckdns.org`.
3. In **current ip**, enter your **static IP** from Part 2 and press **update ip**.
4. Check it from your PC: `nslookup shortly-charan.duckdns.org` should answer with your static IP. It can take a few minutes.

## Part 4. Set up the server

Open the instance in Lightsail and press **Connect using SSH**. A terminal opens in the browser. Paste each block and wait for it to finish.

**1. Add 2 GB of swap** (a safety margin for the 1 GB of memory):

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
```

`free -h` should show `Swap: 2.0Gi`.

**2. Install Docker and git:**

```bash
sudo apt-get update && sudo apt-get install -y git
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
exit
```

`exit` closes the terminal. Press **Connect using SSH** again, so the group change takes effect. Then check:

```bash
docker --version && docker compose version && uname -m
```

`uname -m` must print `x86_64`, which is what the images are built for.

**3. Get the deployment files:**

```bash
git clone https://github.com/SinghCharanjeet11/Shortly.git
cd Shortly/deploy/lightsail
```

If the repository is private, git asks for a username (your GitHub username) and a password: paste the token from Part 1, not your GitHub password.

**4. Only if your images are private,** sign Docker in with the same token:

```bash
read -rs GHCR_TOKEN && echo "$GHCR_TOKEN" | docker login ghcr.io -u SinghCharanjeet11 --password-stdin && unset GHCR_TOKEN
```

Paste the token (nothing shows while you paste), then press Enter. It should say `Login Succeeded`.

**5. Create the settings file** with fresh random secrets. Use your own DuckDNS name:

```bash
sh make-env.sh shortly-charan.duckdns.org
cat .env
```

**Copy the whole `.env` output into a password manager now.** The database password in it is written into the database the first time it starts; if you lose it, you cannot reconnect to that data.

**6. Start everything:**

```bash
docker compose pull
docker compose up -d
docker compose ps
```

The first `pull` downloads about 2.5 GB. In `docker compose ps`, `migrate` should show `Exited (0)` (it ran the database setup and stopped, as intended) and the other six should be `Up`, with `api` and `client` marked `(healthy)` after a minute.

**7. Watch Caddy get the certificate:**

```bash
docker compose logs caddy | grep -i certificate
```

Look for `certificate obtained successfully`. If you see errors instead, see Troubleshooting below.

## Part 5. Check the live site

From your PC:

1. `https://shortly-charan.duckdns.org/health` shows `{"status":"ok",...}`.
2. `https://shortly-charan.duckdns.org/ready` shows `"database":true,"cache":true`.
3. `https://shortly-charan.duckdns.org/metrics` shows a 404 page, as intended.
4. Open the site, shorten a link and open it.
5. **Sign up** with your real email, create a link, **reload the page** (you stay signed in), open the link, and see the click on your dashboard within a few seconds.

## Part 6. Make yourself the admin

The demo accounts never exist in production. Promote the account you just created, using your email:

```bash
docker compose exec postgres psql -U shortly -d shortly -c "UPDATE users SET role = 'ADMIN' WHERE email = 'you@example.com';"
```

It should print `UPDATE 1`. **Sign out and sign in again**, and the **Admin** tab appears.

## Updating after a new release

When you merge new work into `main`, wait for **Publish images** to finish, then on the server:

```bash
cd ~/Shortly && git pull
cd deploy/lightsail
docker compose pull && docker compose up -d
docker image prune -f
```

Database changes are applied automatically: `migrate` runs before the API starts.

## Backups

- **Whole server:** Lightsail → your instance → **Snapshots** → enable **automatic snapshots** (daily). Snapshots are billed per GB stored; check the Lightsail pricing page.
- **Database only**, into a file on the server:

```bash
docker compose exec -T postgres pg_dump -U shortly shortly | gzip > ~/shortly-$(date +%F).sql.gz
```

## Troubleshooting

| Symptom                                               | Cause and fix                                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser can't connect at all                          | Port 443 is not open: Part 2, step 7.                                                                                                                               |
| Caddy logs show certificate errors                    | DuckDNS doesn't point at the static IP yet (`nslookup` it), or port 80 or 443 is closed. Fix it, then `docker compose restart caddy`.                               |
| `docker compose pull` says `denied` or `unauthorized` | The images are private and Docker isn't signed in: Part 1 step 3, and Part 4 step 4.                                                                                |
| `migrate` exits with `P1000: Authentication failed`   | The database volume was created with another password. Restore the original `.env`, or, only if there is no data to keep, `docker compose down -v` and start again. |
| Signing in works but a reload signs you out           | The site is being opened over plain `http://`. Always use `https://`.                                                                                               |
| Something else                                        | `docker compose logs api --tail 50` (or `worker`, `client`, `caddy`).                                                                                               |

## Cost

The $7 a month plan is a fixed price: it doesn't change with the number of visitors unless you exceed the plan's data transfer (2 TB a month, 1 TB in Mumbai), and a project will not come close. The static IP is free while it's attached. Snapshots, if you turn them on, are extra.
