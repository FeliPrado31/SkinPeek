# Hosting SkinPeek

The bot runs 24/7 on [Cloudflare Containers](https://developers.cloudflare.com/containers/), and keeps its accounts encrypted in a [Supabase](https://supabase.com) database. It can also run on your own PC with Docker.

## How it works

- `Dockerfile` packages the bot.
- `cloudflare/worker.js` is a small Worker that runs every minute. It starts the bot if it isn't running, tells Cloudflare not to stop it for inactivity, and checks that it is connected to Discord. After a crash, a restart or a new version, the bot is back in a minute or two. If it keeps crashing, the Worker waits longer each time, up to an hour, because Discord resets the token of a bot that logs in more than 1000 times a day. A new version is started right away.
- `wrangler.jsonc` is the Cloudflare configuration.
- `misc/userStore.js` encrypts the accounts and stores them in the database, because the container's disk is erased every time it restarts.

## Cost

| Service | Per month |
|---|---|
| Cloudflare Workers Paid plan, which Containers require | 5 USD |
| Container: 512 MiB of memory, 2 GB of disk, running all month | about 4 USD (estimate, assuming 2% CPU use) |
| Supabase Free plan | 0 USD |

Based on the [Containers prices](https://developers.cloudflare.com/containers/platform/pricing/) on December 31, 2026. Taxes are not included.

## Deploy to Cloudflare

1. **Database.** Create a Supabase project on the Free plan. Under **Connect**, copy the **Session pooler** connection string (port 5432) and put your database password in it. In the database settings, download the SSL certificate.
2. **Encryption key.** Generate it on your PC, and keep a copy in your password manager:
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
3. **Cloudflare.** Subscribe to the Workers Paid plan. Then, in **Workers & Pages**, create a Worker from this GitHub repository. Keep the name `skinpeek` and the deploy command `npx wrangler deploy`. Cloudflare builds the image, so you don't need Docker.
4. **Secrets.** In the Worker's settings, under **Variables and Secrets**, add these as type **Secret**:
   - `SKINPEEK_TOKEN`: the Discord bot token
   - `SKINPEEK_OWNER_ID`: your Discord user ID, the only one that can use admin commands
   - `SKINPEEK_ENCRYPTION_KEY`: the key from step 2
   - `DATABASE_URL`: the connection string from step 1
   - `DATABASE_CA_CERT`: the text inside the certificate file from step 1
   - `SKINPEEK_HENRIKDEV_KEY` (optional): your HenrikDev API key, which `/profile` needs
   - `ALERT_WEBHOOK_URL` (optional): a Discord webhook for the failure alerts (see [Monitoring](#monitoring))
   Any other [setting](README.md#settings) can be added the same way. The bot gets new values the next time it starts.
5. **Stop any other copy of the bot.** Two copies with the same token would both answer every command.
6. Within a minute or two, the container's logs should say `Logged in as ...`.
7. In Discord, use `/cookies` and then `/shop`. Error 403 or 1020 means that Riot blocks Cloudflare's IP address. The [admin guide](https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide) says this happens with some hosts, and we haven't tested Cloudflare yet.

After that, every change merged into the main branch is deployed automatically.

To turn the bot off, delete the Worker, or it starts again within a minute. The accounts stay in the database.

Each restart loses the shop statistics and any change made with `@bot !config` or `@bot !status`. Accounts, alerts and user settings are kept.

## Monitoring

Every minute, the Worker asks the bot whether it is connected to Discord. It sends a message to a Discord channel when:

- the bot stopped unexpectedly, and will be started again
- the bot has not been connected to Discord for 5 minutes, and is being restarted
- a secret is missing, so the bot can't start
- the bot is connected again after one of these

You get one message per failure, not one per minute. To turn this on, create a webhook in a private channel (**Edit channel > Integrations > Webhooks**), and save its URL as the `ALERT_WEBHOOK_URL` secret. The alerts don't go through the bot, so they work when it is down.

The logs of the bot and the Worker are in the Worker's **Observability** tab in Cloudflare, and are kept for 7 days. Search there for `error` to find commands that failed. Errors in a single command are only in the logs, and don't send an alert.

If Cloudflare itself stops running the Worker, no alert is sent.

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
- Anyone with access to the Cloudflare account could reach both the key and the data. Turn on two-factor authentication.
- If the key is lost or changed, the bot won't start with the old data. Empty the `skinpeek_users` table and use `/cookies` again.
- The connection to the database is encrypted, and the server's certificate is always checked.
- Leave `storePasswords` off.
- The bot runs as an unprivileged user. Its health check is only reachable by the Worker.
