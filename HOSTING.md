# Hosting SkinPeek

The bot runs 24/7 on a VPS with [Dokploy](https://dokploy.com), next to a Postgres database that keeps the accounts encrypted. It can also run on your own PC with Docker.

## How it works

- `Dockerfile` packages the bot.
- `supervisor.js` runs inside the container. It starts the bot, checks every minute that it is connected to Discord, and restarts it if it isn't. If the bot keeps crashing, it waits longer each time, up to an hour, because Discord resets the token of a bot that logs in more than 1000 times a day.
- `docker-compose.dokploy.yml` runs the bot and its database on the server. Docker starts both again when the server restarts.
- `misc/userStore.js` encrypts the accounts before they reach the database.

## Before you start: does Riot accept the server?

Riot blocks the IP addresses of some hosting companies. The original [admin guide](https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide) names Hetzner. So check your server before relying on it. This needs Docker, which Dokploy installs, but no Riot account and no bot token:

```
docker build -t skinpeek-check https://github.com/FeliPrado31/SkinPeek.git
docker run --rm skinpeek-check node scripts/check-riot.js
```

- `OK` on every line: Riot answers this server. The final test is still `/cookies` and `/shop`, because Riot could refuse a real session.
- `BLOCKED`: don't host the bot there. Ask for another IP address, or choose another company, and check again.
- `UNCLEAR`: something else failed. Try again later, and compare with the result of `node scripts/check-riot.js` on your PC.

Rent the server by the month, not by the year, until this and `/shop` work.

## Set up the server

Dokploy needs at least 2 GB of memory and 30 GB of disk. The cheapest OVH VPS (2 vCores, 4 GB, 40 GB) is enough: the bot and its database can use 512 MB each at most. Use a supported system, such as Ubuntu 24.04.

1. Follow the [installation guide](https://docs.dokploy.com/docs/core/installation). Then open `http://<server IP>:3000` **right away** and create your account, because the first person to open that page becomes the administrator.
2. Follow the [hardening guide](https://docs.dokploy.com/docs/core/guides/production-hardening). At least:
   - turn on two-factor authentication in **Settings > Profile**
   - put the panel behind a domain with HTTPS, and then disable port 3000
   - log in to the server with an SSH key instead of a password

Anyone who gets into the panel or the server can read the bot token, the encryption key and the accounts.

## Deploy the bot

1. In Dokploy, create a project, and in it a **Docker Compose** service. Don't use an **Application**: by default it starts the new version before stopping the old one, and two copies of the bot would answer every command and overwrite each other's accounts.
2. Under **Settings > Source**, connect this GitHub repository, choose the `master` branch and set the compose path to `./docker-compose.dokploy.yml`. With **Autodeploy** on, every change merged into `master` is deployed.
3. In the **Environment** tab, leave **Create .env file** on, and add:
   ```
   SKINPEEK_TOKEN=
   SKINPEEK_OWNER_ID=
   SKINPEEK_HENRIKDEV_KEY=
   SKINPEEK_ENCRYPTION_KEY=
   POSTGRES_PASSWORD=
   SKINPEEK_ALERT_WEBHOOK_URL=
   SKINPEEK_HEARTBEAT_URL=
   ```
   - `SKINPEEK_TOKEN`: the Discord bot token
   - `SKINPEEK_OWNER_ID`: your Discord user ID, the only one that can use admin commands
   - `SKINPEEK_HENRIKDEV_KEY` (optional): your HenrikDev API key, which `/profile` needs
   - `SKINPEEK_ENCRYPTION_KEY`: generate it with `openssl rand -base64 32`
   - `POSTGRES_PASSWORD`: generate it with `openssl rand -hex 32`. It is used in an address, so it can only have letters and numbers. Changing it later doesn't change it in an existing database
   - `SKINPEEK_ALERT_WEBHOOK_URL` and `SKINPEEK_HEARTBEAT_URL` (optional): see [Monitoring](#monitoring)

   Keep a copy of these in your password manager. Without the encryption key, the database and its backups can't be read. Any other [setting](README.md#settings) can be added the same way.
4. **Stop any other copy of the bot**, such as the one on your PC.
5. Click **Deploy**. The logs should say `Logged in as ...`.
6. In Discord, use `/cookies` and then `/shop`.

After changing a variable, deploy again. To turn the bot off, use **Stop** in Dokploy. `@bot !stop skinpeek` isn't enough, because it is started again.

## Backups

In the **Backups** tab of the service, add a daily backup of the database. The type is PostgreSQL, the service is `db`, and the user and the database are both `skinpeek`. Dokploy [saves backups](https://docs.dokploy.com/docs/core/databases/backups) in S3-compatible storage, which you set up first in **Settings > S3 Destinations**. Click **Run now** once to check that it works.

The accounts in the backups are encrypted, but the key isn't in them. If you lose the database without a backup, everyone has to use `/cookies` and set their alerts again.

## Monitoring

**The bot.** `supervisor.js` sends a message to a Discord channel when the bot stops, when it hasn't been connected for 5 minutes, and when it is connected again. You get one message per failure. Create a webhook in a private channel (**Edit channel > Integrations > Webhooks**) and save its URL as `SKINPEEK_ALERT_WEBHOOK_URL`. These alerts don't go through the bot, so they work when it is down.

**The server.** If the whole server goes down, nothing on it can warn you. For that, create a check in a monitoring service outside the server that expects a request every minute, such as [Healthchecks.io](https://healthchecks.io), and save its URL as `SKINPEEK_HEARTBEAT_URL`. That URL is requested every minute while the bot is connected to Discord, and the service warns you when the requests stop. Nothing else is sent.

**Deployments and backups.** Dokploy can [notify](https://docs.dokploy.com/docs/core/overview) a Discord channel when a build or a backup fails. It has no notification for a service that crashes, which is why the bot has its own.

**Logs.** They are in the **Logs** tab of the service. Search for `error` to find commands that failed. Docker keeps the last 30 MB, and deletes them when a new version is deployed.

## Run on your PC with Docker

You need [Docker Desktop](https://docs.docker.com/desktop/). Copy `.env.example` to `.env`, fill it in, and run:

```
docker compose up -d --build
docker compose logs -f
```

- Stop: `docker compose down`
- Update: `git pull`, then `docker compose up -d --build`
- Coming from the older `docker-compose.yml`? Your accounts are kept, because they stay in the same `data` folder. Copy your settings from `config.json` to `.env`, or move `config.json` into that folder.
- On Linux, the container takes ownership of the `data` folder, so you may need `sudo` to open it.

The bot only works while the PC is on and awake. Without `DATABASE_URL`, the accounts stay in the `data` folder, **not encrypted**. That is the same folder that `node SkinPeek.js` uses, so don't run both at once.

## How long a Riot session lasts

- The access token lasts one hour. The bot renews it by itself using the cookies.
- Riot doesn't publish how long the cookies last. In [community tests](https://valapidocs.techchrism.me/endpoint/cookie-reauth) they lasted about three weeks when all of them were kept, and one week with only `ssid`. So paste all of them into `/cookies`.
- When they expire, the bot deletes the session but keeps your alerts. If you have alerts or the daily shop turned on, it tells you in that channel to use `/cookies` again.

## Security

- With `DATABASE_URL`, all user data is encrypted with AES-256-GCM, and Discord IDs are stored as keyed hashes. The key is not in the database, so a copy of the database is not enough to read it.
- Anyone with access to the server or to Dokploy could reach both the key and the data. Turn on two-factor authentication.
- If the key is lost or changed, the bot won't start with the old data. Empty the `skinpeek_users` table and use `/cookies` again.
- The database can only be reached from the bot's container. If you use an external database instead, the connection is encrypted and its certificate is always checked.
- Leave `storePasswords` off.
- The bot runs as an unprivileged user. Its health check is only reachable from its own container, and it opens no ports to the internet.
