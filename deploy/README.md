# Deploying CourtHub

One repository, two images, one server:

```
internet ──HTTPS──► caddy ──► web (gateway + React app) ──► backend (Spring Boot) ──► PostgreSQL
```

| Piece | Image | Notes |
|---|---|---|
| `caddy` | `caddy:2.8.4` | HTTPS certificates for the platform address and for businesses' own domains |
| `web` | `ghcr.io/<owner>/courthub-web:<version>` | Built from `bff/Dockerfile`: the gateway serves the built React app |
| `backend` | `ghcr.io/<owner>/courthub-backend:<version>` | Built from `backend/Dockerfile`. Not published on any port |
| PostgreSQL | managed (recommended) or `postgres` with the `local-db` profile | Flyway applies migrations when the backend starts |

**Run exactly one backend.** Live updates (kitchen screens, pickup board) are kept in its memory and its timed
jobs (reminders, billing, cleanup) would run once per copy. Running several needs Redis for live updates and a lock
for the timed jobs first.

Both images of a release carry the same version tag, so the gateway and backend always match.

## Releasing

```sh
git tag v1.2.0
git push origin v1.2.0
```

The **Release** workflow then:
1. runs the same checks as CI;
2. builds both images and pushes them to GitHub's container registry (private, like the repository);
3. if deploying is set up (below), runs `deploy.sh v1.2.0` on the server over SSH and checks `/api/health`.

### Database changes in a release

Migrations only go forward and run before the new web image starts. Keep each release's migrations working with
the previous version too (add columns or tables; rename or drop only in a later release), so rolling back stays safe.

## Rolling back

On the server:

```sh
cd /opt/courthub && ./deploy.sh v1.1.0
```

Database migrations are not undone (see above).

## First-time server setup

1. **Server.** Ubuntu 24.04 LTS, 2 vCPU and 4 GB RAM is plenty to start, in an Indian region (e.g. AWS ap-south-1
   or DigitalOcean BLR1). Firewall: allow only 22, 80 and 443. Install Docker Engine with the Compose plugin
   (docs.docker.com/engine/install/ubuntu).
2. **Deploy user.**
   ```sh
   sudo adduser --disabled-password deploy && sudo usermod -aG docker deploy
   sudo mkdir -p /opt/courthub && sudo chown deploy: /opt/courthub
   ```
   Membership of the `docker` group is equivalent to root on this server: only the deploy key may log in as `deploy`.
3. **DNS.** An A record for the platform address (`SITE_DOMAIN`) pointing at the server.
4. **Database.** A managed PostgreSQL (16 or newer) in the same region with automatic backups and point-in-time
   restore on. Create a `courthub` database and user, and allow connections only from the server.
5. **Files.** Copy `docker-compose.yml`, `Caddyfile` and `deploy.sh` from this folder to `/opt/courthub`, then
   create the settings files from the templates and fill them in:
   ```sh
   cp .env.example .env              # version, image prefix, SITE_DOMAIN, ACME_EMAIL
   cp backend.env.example backend.env  # database, secrets, email, billing … (openssl rand -hex 32 for secrets)
   cp web.env.example web.env          # INTERNAL_KEY, the same value as in backend.env
   chmod 600 .env backend.env web.env && chmod +x deploy.sh
   ```
   `PUBLIC_URL` must be `https://<SITE_DOMAIN>`: email links and passkeys are tied to it. Keep `SEED_DEMO=false`.
   Store `APP_ENCRYPTION_KEY` in your password manager as well: without it stored Razorpay keys and authenticator
   secrets can't be read.
6. **Registry login** (the images are private). Create a GitHub personal access token (classic) with only
   `read:packages`, then as `deploy`:
   ```sh
   docker login ghcr.io -u <github-user>   # paste the token when asked
   ```
7. **First release.** Push a tag (above) and wait for the images, then on the server:
   ```sh
   cd /opt/courthub && ./deploy.sh v1.0.0
   ```
   The first platform owner (`PLATFORM_ADMIN_EMAIL`) gets an email to choose a password, then sets up two-factor.
   Invite a second owner straight away.

### Automatic deploys from GitHub

Until this is done, releases stop after pushing the images and you run `deploy.sh` yourself.

1. Make a key used only for deploying, on your own computer:
   `ssh-keygen -t ed25519 -f courthub-deploy -N "" -C courthub-deploy`.
   Add `courthub-deploy.pub` to `/home/deploy/.ssh/authorized_keys` on the server.
2. Get the server's host key: `ssh-keyscan -t ed25519 <server>`. Compare its fingerprint
   (`ssh-keygen -lf -` on the output) with the one your provider shows in its console.
3. In GitHub, **Settings → Environments → New environment** `production`. Add yourself as a required reviewer,
   so each release waits for your approval. Add the environment secrets `DEPLOY_SSH_KEY` (the contents of the
   private key `courthub-deploy`) and `DEPLOY_KNOWN_HOSTS` (the `ssh-keyscan` line). Then delete the private key
   from your computer.
4. In **Settings → Secrets and variables → Actions → Variables** add the repository variables `DEPLOY_HOST`
   (server address), `DEPLOY_USER` (`deploy`), `SITE_URL` (`https://<SITE_DOMAIN>`) and, if not `/opt/courthub`,
   `DEPLOY_DIR`.

## Day to day

| Task | Command (in `/opt/courthub`) |
|---|---|
| What's running | `docker compose ps` |
| Logs | `docker compose logs -f --tail 200 backend` (or `web`, `caddy`) |
| Restart the backend | `docker compose restart backend` |
| Change a setting | edit `backend.env` or `web.env`, then `docker compose up -d backend web` |
| Platform owner locked out (break-glass) | `docker compose run --rm backend --break-glass=owner@example.com` prints a 30-minute link and emails the other owners |

## Businesses' own domains

A business adds its address in its settings and points it at this server (an A record to the server's IP, or a
CNAME to `SITE_DOMAIN`). Caddy gets a certificate on the first visit after checking with the gateway that a business
has that address (`/internal/tls-allowed`, reachable only from Caddy). Let's Encrypt allows 50 certificates per
registered domain per week, which a business's single address never reaches.

## Backups

- **Managed database:** keep automatic backups and point-in-time restore on (at least 7 days). Practise a restore
  into a new database once before launch.
- **`local-db` profile:** a nightly dump copied off the server, for example from cron:
  ```sh
  docker compose exec -T postgres pg_dump -U courthub -Fc courthub > /var/backups/courthub-$(date +%F).dump
  ```
  then copy it to storage elsewhere (e.g. S3) and delete local dumps older than 14 days.
- **Settings:** keep `backend.env` (above all `APP_ENCRYPTION_KEY`) in your password manager. Everything else,
  including uploaded photos, is in the database; certificates are re-issued automatically if lost.
