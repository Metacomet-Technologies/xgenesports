# Weekly Invite Challenge: setup guide

The XGeN site now runs a small Discord bot of its own that tracks who invited whom,
keeps a weekly leaderboard at `/invite-challenge.html`, and announces the winner in
Discord every Monday. It runs inside the same Cloudflare Worker that serves the site.

MEE6's Invite Tracker can't be used for this: it has no way to share its numbers with
the website and its counts can't be reset each week. Invite links made with MEE6's
`/invites` command belong to the MEE6 bot, so they **don't count** for the challenge.
Members should use `/challenge` (or Discord's own *Invite People* button) instead.

## How it works

- Every minute the Worker reads the server's member list and invite links from Discord.
- When a new member shows up and exactly one invite link's use count went up, that
  link's owner gets the credit. If two links went up in the same minute, or nothing
  matches, the join is saved as **unattributed** for staff to assign by hand.
- An invite **counts** once the new member has stayed 7 days and finished verification
  (they have the verified role, or have passed Discord's membership screening if no
  role is set). It counts toward the week it reaches that point.
- These never count: people who were already in the server when tracking started or
  who left and came back, bots, Discord accounts younger than 14 days, inviting
  yourself, the website's Join link (`rK3yhUPV92`), and anyone in `EXCLUDED_INVITER_IDS`.
- New members who never verify within 7 days after the hold are dropped.
- Weeks run Monday 12:00 AM to Sunday 11:59 PM Eastern. Monday at noon Eastern the
  bot locks last week's result and, if `ANNOUNCE_CHANNEL_ID` is set, posts the winner.
  Until then staff can still void invites from last week.
  Ties go to whoever reached that count first.
- Nobody is paid automatically. Staff buy and send the gift card to the winner.

## What you need to set up (one time)

### 1. Create the Discord bot

1. Go to <https://discord.com/developers/applications> and choose **New Application**
   (name it "XGeN" or similar and give it the XGeN logo).
2. **Bot** tab: choose **Reset Token**, copy the token and keep it private.
   Turn on **Server Members Intent** under *Privileged Gateway Intents*.
3. **General Information** tab: copy the **Application ID** and **Public Key**.
4. **OAuth2 → URL Generator**: tick the `bot` and `applications.commands` scopes,
   then these bot permissions: *View Channels*, *Send Messages*, *Create Instant
   Invite* and *Manage Server* (Discord only shows invite use counts to bots with
   Manage Server). Open the generated link and add the bot to the XGeN server.
5. In Discord, turn on **Developer Mode** (User Settings → Advanced), then right-click
   to copy these IDs:
   - the server (`GUILD_ID`)
   - the channel that `/challenge` links should point to, usually #welcome or
     #general (`INVITE_CHANNEL_ID`). The bot needs *Create Instant Invite* there.
   - the role new members get after verification, if you use one (`VERIFIED_ROLE_ID`)
   - the channel for the Monday winner post (`ANNOUNCE_CHANNEL_ID`). Leave it empty
     until you're ready to announce.
   - user IDs of staff who shouldn't win (`EXCLUDED_INVITER_IDS`, comma separated)

### 2. Create the database

Done: the `xgen-invite-challenge` D1 database exists in the Metacomet Technologies
Cloudflare account, its id is in `wrangler.toml`, and `migrations/0001` is already
applied. The deploy doesn't touch the database, so the GitHub Actions token needs no
new permissions. If a later change adds a migration, apply it before merging:

```sh
npx wrangler d1 migrations apply xgen-invite-challenge --remote
```

### 3. Fill in the settings and secrets

Put the IDs from step 1 under `[vars]` in `wrangler.toml`. Once the Worker code is
deployed (step 4), add the bot token as a secret. The dashboard won't take secrets while
the site is static files only. Add it either in the Cloudflare dashboard (Workers & Pages → xgenesports → Settings →
Variables and Secrets → Add → type *Secret*, name `DISCORD_BOT_TOKEN`) or with:

```sh
npx wrangler secret put DISCORD_BOT_TOKEN
```

`ADMIN_TOKEN` (any long random string) is only needed for the staff tools below, and
can be added the same way later. Secrets are never stored in the repo.

### 4. Deploy and connect

1. Merge the pull request. GitHub Actions runs the tests, and Cloudflare Workers Builds deploys main. The bot registers the `/challenge` command by itself
   within a minute.
2. In the Discord developer portal, **General Information → Interactions Endpoint
   URL**: enter `https://xgenesports.com/api/discord/interactions` and save.
   Discord checks the URL right away, so this only works after the deploy.

Tracking starts on the first sync after the bot can see the server. Everyone already
in the server at that moment is treated as an existing member.

### 5. MEE6

- Rename MEE6 and change its picture with MEE6's **Bot Personalizer** in the MEE6
  dashboard (a premium feature).
- Consider turning off MEE6's Invite Tracker, or tell members its `/invites` links
  don't count for the challenge, so nobody gets confused.

## Staff tools

All need `-H "Authorization: Bearer $ADMIN_TOKEN"`.

| What | Request |
| --- | --- |
| Joins that need a person to assign | `GET /api/admin/joins?status=unattributed` |
| All recent joins (or `?status=pending`, `qualified`, `voided`…) | `GET /api/admin/joins` |
| Give a join to a member | `POST /api/admin/joins/<id>` with `{"action":"assign","inviter_id":"<user id>"}` |
| Remove a fake invite | `POST /api/admin/joins/<id>` with `{"action":"void","reason":"alt account"}` |
| Preview Monday's post | `GET /api/admin/announcement-preview` (`?week=current` for this week) |
| Run a sync now | `POST /api/admin/sync` |
| Register `/challenge` again by hand | `POST /api/admin/register-commands` |

A voided invite stays voided. Last week's result is locked at noon Eastern on Monday,
so void suspicious invites before then.

## Settings reference

| Setting | Default | Meaning |
| --- | --- | --- |
| `HOLD_DAYS` | 7 | Days a new member must stay before the invite counts |
| `VERIFY_GRACE_DAYS` | 7 | Extra days to finish verification before the join is dropped |
| `MIN_ACCOUNT_AGE_DAYS` | 14 | Discord accounts younger than this don't count |
| `ANNOUNCE_HOUR` | 12 | Hour on Monday (Eastern) to lock last week and announce |
| `PRIZE_TEXT` | `$10 gift card` | Shown on the site and in the Discord post |
| `EXCLUDED_INVITE_CODES` | `rK3yhUPV92` | Links that never earn credit |
