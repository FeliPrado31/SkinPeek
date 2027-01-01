# Hosting SkinPeek

The bot runs 24/7 on a VPS with [Dokploy](https://dokploy.com), next to a Postgres database that keeps the accounts encrypted. It can also run on your own PC with Docker.

## How it works

- `Dockerfile` packages the bot.
- `supervisor.js` runs inside the container. It starts the bot, checks every minute that it is connected to Discord, and restarts it if it isn't. If the bot keeps crashing, it waits longer each time, up to an hour, because Discord resets the token of a bot that logs in more than 1000 times a day.
- `docker-compose.dokploy.yml` runs the bot and its database on the server. Docker starts both again when the server restarts.
- `misc/userStore.js` encrypts the accounts before they reach the database.

## Set up the server

Dokploy needs at least 2 GB of memory and 30 GB of disk. The cheapest OVH VPS (2 vCores, 4 GB, 40 GB) is enough: the bot and its database can use 512 MB each at most. Rent it by the month, not by the year, until `/shop` works from it.

Dokploy's panel holds the bot token and the encryption key, and the first person to open it becomes its administrator. Its installer publishes the panel on port 3000 without encryption, so these steps close that port **before** installing it. Follow them in order.

You type the commands in a terminal: PowerShell on Windows, Terminal on Mac or Linux. Replace `<server IP>` with your server's IPv4 address, such as `203.0.113.10`.

### 1. Create a key to log in

On your PC, run this and press Enter at every question. If it says that the file already exists, answer `n` and use that one.

```
ssh-keygen -t ed25519
```

Then show the public half, which is safe to share. Never share the other file, the one without `.pub`.

```
cat ~/.ssh/id_ed25519.pub
```

### 2. Get the server

Order the VPS with **Ubuntu 24.04** and nothing else installed. If you are asked for an SSH key, paste the line from step 1. The provider then tells you the server's IP address and user name. On OVH with Ubuntu, the user is normally `ubuntu`.

### 3. Close port 3000 in the provider's firewall

Do this in the provider's website, not on the server: Docker opens its ports around `ufw`, the usual firewall of Ubuntu.

On OVH it is the **Edge Network Firewall**. [OVH's guide](https://docs.ovhcloud.com/en/guides/bare-metal-cloud/dedicated-servers/firewall-network.md) shows where to find it for your server's IPv4 address. Add these rules, and then make sure that the firewall itself is **enabled**:

| Sequence | Action | Protocol | Port | TCP option |
|---|---|---|---|---|
| 0 | PERMIT | TCP | | ESTABLISHED |
| 1 | PERMIT | TCP | destination 22 | |
| 2 | PERMIT | TCP | destination 80 | |
| 3 | PERMIT | TCP | destination 443 | |
| 4 | PERMIT | UDP | **source** 53 | |
| 5 | PERMIT | ICMP | | |
| 19 | DENY | IPv4 | | |

They are read from top to bottom, and the last one closes everything that isn't in the list. Rule 1 lets you log in, and rule 4 lets the server look up addresses.

This firewall has two gaps: it doesn't filter traffic that comes from inside OVH's network, and its rules are for IPv4. Step 7 closes the port on the server too. Until then, don't leave the installation halfway.

### 4. Log in and update the server

```
ssh <user>@<server IP>
```

The first time, answer `yes`. When you see the server's name at the start of the line, you are in, and what you type runs there. Then:

```
sudo apt update && sudo apt upgrade -y
sudo reboot
```

That disconnects you. Wait a minute and log in again.

If it asked for the server's password, your key isn't there yet. Run this on your PC to add it, and the next login won't ask:

```
cat ~/.ssh/id_ed25519.pub | ssh <user>@<server IP> "umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys"
```

### 5. Install Dokploy, and create your account at once

Have the second command of this step ready before you start. On the server:

```
curl -sSL https://dokploy.com/install.sh | sudo sh
```

As soon as it finishes, open **another** terminal on your PC and leave this running. It is a private tunnel to the panel, encrypted by SSH:

```
ssh -L 3000:127.0.0.1:3000 <user>@<server IP>
```

Open <http://localhost:3000> on your PC, not the address that the installer shows, and create your account with a long password that you don't use anywhere else. Whenever you want to use the panel, open the tunnel first.

If the page asks you to **log in** instead of creating an account, and you never created one, someone else did. Reinstall the server from the provider's website and start again.

### 6. Check that nobody else can reach the panel

Close the tunnel, and open `http://<server IP>:3000` on your phone with Wi-Fi off. It must **not** load. If it does, go back to step 3 before going on.

### 7. Lock the rest

1. Turn on two-factor authentication in the panel, in **Settings > Profile**.
2. Remove the panel's public port. Dokploy only offers this once the panel has a [domain with HTTPS](https://docs.dokploy.com/docs/core/certificates) and you are using it through that domain: **Infrastructure > Dokploy Server > Server > Disable Port 3000**. Save the recovery command it shows, in case the domain stops working. If you don't have a domain, close the port on the server with [`ufw-docker`](https://github.com/chaifeng/ufw-docker), as the hardening guide explains.
3. Follow the host section of Dokploy's [hardening guide](https://docs.dokploy.com/docs/core/guides/production-hardening): log in with keys only, automatic security updates and Fail2Ban. Before you turn off passwords, check from a second terminal that your key works, or you could lock yourself out.

Anyone who gets into the panel or the server can read the bot token, the encryption key and the accounts.

## Check that Riot accepts the server

Riot blocks the IP addresses of some hosting companies. The original [admin guide](https://github.com/giorgi-o/SkinPeek/wiki/SkinPeek-Admin-Guide) names Hetzner. So check yours before deploying the bot. Run this on the server. It needs Docker, which Dokploy has just installed, but no Riot account and no bot token:

```
sudo docker build -t skinpeek-check https://github.com/FeliPrado31/SkinPeek.git
sudo docker run --rm skinpeek-check node scripts/check-riot.js
```

- `OK` on every line: Riot answers this server. The final test is still `/cookies` and `/shop`, because Riot could refuse a real session.
- `BLOCKED`: don't host the bot there. Ask for another IP address, or choose another company, and check again.
- `UNCLEAR`: something else failed. Try again later, and compare with the result of `node scripts/check-riot.js` on your PC.

## Deploy the bot

1. In Dokploy, create a project, and in it a **Docker Compose** service. Don't use an **Application**: by default it starts the new version before stopping the old one, and two copies of the bot would answer every command and overwrite each other's accounts.
2. Under **Settings > Source**, choose the `master` branch of this repository and set the compose path to `./docker-compose.dokploy.yml`. If the panel has a domain, connect it with **GitHub** and turn on **Autodeploy**, so that every change merged into `master` is deployed. If it doesn't, GitHub can't reach the panel: use **Git** with the address `https://github.com/FeliPrado31/SkinPeek.git`, and click **Deploy** after each change.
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

### Bring your accounts from a PC

The database starts empty, so the simplest is to use `/cookies` and set your alerts again. The bot also moves the accounts in its `data/users` folder into an empty database the first time it starts with `SKINPEEK_DATABASE_URL`. In Dokploy that folder is in the `bot_data` volume, so copy the files there before the first start. After moving them, the bot leaves the old files in `data/users.imported-...`, **not encrypted**. Delete them once everything works.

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

The bot only works while the PC is on and awake. Without `SKINPEEK_DATABASE_URL`, the accounts stay in the `data` folder, **not encrypted**. That is the same folder that `node SkinPeek.js` uses, so don't run both at once.

## How long a Riot session lasts

- The access token lasts one hour. The bot renews it by itself using the cookies.
- Riot doesn't publish how long the cookies last. In [community tests](https://github.com/techchrism/riot-auth-test) they lasted between one and three weeks. Tick **Stay signed in** when you sign in to Riot, because without it they [last a day](https://github.com/giorgi-o/SkinPeek/wiki/How-to-get-your-Riot-cookies).
- When they expire, the bot deletes the session but keeps your alerts. If you have alerts or the daily shop turned on, it tells you in that channel, with a button to sign in. See [When an alert can't be checked](README.md#when-an-alert-cant-be-checked).

## Security

- With `SKINPEEK_DATABASE_URL`, accounts, Riot sessions, alerts and settings are encrypted with AES-256-GCM, and Discord IDs are stored as keyed hashes. The key is not in the database, so a copy of the database is not enough to read them.
- The `data` folder (`bot_data` in Dokploy) is **not encrypted**. It keeps each account's latest and past shops and the statistics, all with Riot account IDs, but no sessions.
- Anyone with access to the server or to Dokploy could reach both the key and the data. Turn on two-factor authentication.
- If the key is lost or changed, the bot won't start with the old data. Empty the `skinpeek_users` table and use `/cookies` again.
- The database can only be reached from the bot's container. If you use an external database instead, the connection is encrypted and its certificate is always checked. Special characters in its password must be URL-encoded in `SKINPEEK_DATABASE_URL`, for example `#` as `%23`.
- The bot runs as an unprivileged user. Its health check is only reachable from its own container, and it opens no ports to the internet.
