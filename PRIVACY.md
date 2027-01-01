# Privacy policy

This policy covers the SkinPeek bot run by the owner of this repository. Anyone who hosts their own copy is responsible for the data in it, and needs their own policy.

SkinPeek isn't affiliated with Discord or Riot Games.

## What the bot stores

| Data | Why |
| --- | --- |
| Your Discord user ID | To know which Riot accounts are yours |
| Your Riot account ID, name and region | To ask Riot for your shop and show whose it is |
| Your Riot session (cookies and access tokens) | To see your shop without asking you to sign in each time. Anyone who has them could use your Riot session, so treat them like a password |
| Your alerts, with the ID of the channel where you set them | To tell you when a skin is on sale. `/ranking` shows everyone the skins that the most people have alerts for, without saying who. A skin is only there if at least 5 people have an alert for it and at least 5 don't, and the list changes once a day |
| When you signed in, when your shop was last checked, when you were last told about a problem, which skins of your Night Market and of the bundles you were told about, and which alert could not be delivered | To check the shops it missed, to not repeat the same message, and to tell you about that alert later |
| Your settings, including your language | To answer the way you chose |
| Your latest shop | To avoid asking Riot again on the same day |
| The skins and night markets in your shops of the last 365 days, by default | To show you your past shops later, because Riot only gives the current one. You can turn this off in `/settings`, and so can the person who runs the bot |
| How many times each skin appeared in shops each day, and the Riot account IDs that were counted that day | For `/stats` and `/ranking`, and to count each shop only once, unless the person who runs the bot turned statistics off. Your shop isn't counted while you don't let others see it in `/settings`. The IDs are deleted when the day ends, and the counts after 14 days by default |

The bot never asks for your Riot password.

The bot also writes logs with the names of the people who use it and the commands they run, to find errors. It doesn't read the messages in your server, apart from those that mention the bot.

## Who receives it

- **Riot Games** receives your session, to return your shop, balance, collection and other game data.
- **Discord** receives the answers the bot sends. Answers in a channel can be seen by the people in it.
- **The hosting company**, if the bot runs on a rented server, stores the data and its backups. Your account, session, alerts and settings are encrypted in the database and in its backups. Your latest and past shops and the statistics are stored without encryption, with your Riot account ID.
- **HenrikDev** (an unofficial Valorant API) receives your Riot account ID and region if you or someone you allow uses `/profile`.

Your data isn't sold, used for advertising or used to train AI models.

## Who can see it inside Discord

By default, other people in your server can use the bot to see your shop, collection or profile. Turn this off with `/settings set`.

## How to delete it

- `/logout` deletes your Riot session, and keeps your account, alerts and settings.
- `/history` has a button to delete the past shops of the account.
- `/forget` deletes your account, session, alerts, settings and saved shops, and your Riot account ID from the statistics. What stays there are counts, which don't say whose shop it was.
- Backups keep deleted data. The encrypted ones of a database keep it until newer ones replace them. Without a database, the person who runs the bot can make copies on their computer. Those aren't encrypted, and keep it until that person deletes them.
- Logs aren't deleted by `/forget`. To ask for that, contact us as explained below.

You can also end the session from Riot's side by signing out everywhere in your Riot account settings.

## Contact

To ask about your data, ask for it to be corrected or deleted, or report a problem, write to the bot's owner. `/info` shows their Discord name. Never send cookies, passwords or tokens.
