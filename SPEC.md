# SkinPeek: what it does today

**Goal.** Valorant players see their daily shop in Discord and find out when a skin they want appears, without opening the game. It has to work for someone who knows nothing about bots.

## What it does

- **Account:** sign in with a Riot cookie (`/cookies`), several accounts per person, sign out (`/logout`), delete everything (`/forget`).
- **Shop:** `/shop`, `/history` (past shops, only the person sees them), `/bundles`, `/bundle`, `/nightmarket`, `/balance`. Under each skin there is help to decide: what the person already has, which others only see if their collection isn't hidden, and if it can come to the Night Market.
- **Alerts:** for a skin, a weapon or a collection (`/alert`, `/alerts`, `/testalerts`). They look at the daily shop, the Night Market and the featured bundles. `/settings` can also send the whole shop every day.
- **Player:** `/collection`, `/battlepass`, and `/profile`, which needs a HenrikDev key.
- **Others:** `/ranking` (most seen in 7 days and most wanted, of everyone who uses the bot, without letting anyone work out whose alerts or hidden shop they are), `/stats`, `/valstatus`, `/info`, and "View shop" and "View collection" on a user's menu.
- **Languages:** 19. English is the default.

## Out of scope

- Asking for a Riot password. Discord forbids it.
- Buying, or changing anything in the Riot account.
- Being a public bot. For now only its owner can add it to a server.

## It works if

1. A skin with an alert gets one message after the shop changes at 00:00 GMT, also if the bot restarts. In the Night Market and in a bundle, which last for days, it's told once, in the first daily check. Known gap: it can repeat if the bot dies right after sending it.
2. A shop that couldn't be checked is checked again every 15 minutes, until it works or the shop changes.
3. Riot has to reject a session 3 times, at least 10 minutes apart, before the person is told that it closed. Their alerts are kept.
4. Someone signed out who opens `/alerts` sees that they are paused and how to sign in, not the usual list.
5. What others can see of a person follows that person's `/settings`.
6. After `/forget`, the account, session, alerts, settings and saved shops are gone, and the statistics only keep counts. Backups keep them until they are deleted: nothing deletes the ones in `data` by itself. [PRIVACY.md](PRIVACY.md) matches what the bot stores.
7. Secrets never appear in the log or in Discord, and admin commands only work for who is in `SKINPEEK_OWNER_ID`, or `ownerId` in an old `config.json`: people, or every member of a role or server if it has their ID.
8. Every text exists in every language.

`npm test` covers most of this with a fake Discord and Riot. The `live-test` skill covers the real ones. Not seen live yet: an open night market, a session that Riot closed by itself, several shards, and a real server.

## Decisions that are hard to undo

| Decision | Why |
| --- | --- |
| Sign in only with cookies | Discord doesn't allow bots to ask for passwords, and Riot's password sign-in needs a captcha |
| One copy of the bot per token and database | Users are kept in memory and saved in the background, so two copies would overwrite each other |
| Accounts in files, or encrypted in Postgres with `SKINPEEK_ENCRYPTION_KEY` | Files are enough on a home computer. On a rented server, a leaked database is useless without the key. If the key is lost, everyone has to sign in again |
| Secrets in `.env` or the environment, never in the repository or in Discord | The repository is public |
| Unofficial Riot endpoints | There is no official one for the shop. They can change without notice, and we don't know if Riot bans accounts for this |
