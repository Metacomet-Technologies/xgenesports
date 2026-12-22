# Server points

The XGeN bot gives members points for taking part. Points are separate from the skill
rating in NeatQueue, so being active never changes who someone is matched with.
NeatQueue also keeps its own points; those are not used here.

| Action | Points | Limit | How the bot knows |
| --- | --- | --- | --- |
| Join the server | 100 | Once | Member list |
| Accept the rules | 50 | Once | Discord's rules screening |
| Pick a rank in #ranks | 50 | Once | Any role from Bronze to Supersonic Legend |
| Here at launch (through Dec 21, 2026 Eastern) | 500 | Once | When the bot first saw them |
| Post a clip | 25 | One a day (Eastern) | Video upload or clip link in `CLIPS_CHANNEL_ID` |
| Play a queue match | 50, +25 for a win | None | NeatQueue webhook |
| Invite someone who stays | 200 | None | The invite challenge; removed if staff void the invite |
| Play in a tournament | 250 | Per event | NeatQueue's results, the next day. See `TOURNAMENTS.md` |
| 1st / 2nd / 3rd | 1,000 / 600 / 300 | Per event | Same |

Members already in the server get the join, rules and rank points on the first run.
Clips count from the first run on. The values are in `worker/points.js`.

## Founding Member role

The bot gives this role to anyone who was in the server before 2027 (Eastern) and has 5
invites that counted in the invite challenge. The invites have no deadline. `/points` shows
progress. The bot never takes the role away, and only invites since tracking started on
Dec 14, 2026 count. For older invites, staff can give the role by hand.

It needs `FOUNDING_ROLE_ID` in `wrangler.toml`, **Manage Roles** on the bot's role, and the
bot's role placed above Founding Member.

## Reward roles

Given automatically within a minute of reaching the total. The bot never takes them away.

| Points earned | Role |
| --- | --- |
| 1,000 | Regular |
| 2,500 | Veteran (name color) |
| 5,000 | All-Star (listed separately) |
| 10,000 | Legend (listed separately, with its own chat) |

"Elite" isn't used because NeatQueue already has a rank with that name.

The bot creates these roles and the shop's color roles itself, a few per minute, and puts them
right below its own role. None of them carry permissions. Their IDs are in the `meta` table under
`reward_roles`. If staff delete one, the bot won't make it again.

## Points shop

What a member can spend is everything they earned minus what they've bought (`shop_purchases`).
Spending never changes their earned total, so it can't lower their role or leaderboard place.

| Item | Price | How it works |
| --- | --- | --- |
| Name color | 1,000 once | `/name-color`. Switching or turning it off is free |
| Custom role | 5,000 | `/custom-role`. The points are set aside and the request goes to `ROLE_REQUESTS_CHANNEL_ID`. Someone with Manage Server presses **Approve** or **Decline**; declining gives the points back |

To remove a custom role someone misuses, delete the role in Discord. The bot won't bring it back.
Prices are in `worker/shop.js`; reward totals and colors are in `worker/rewards.js`.

## Commands

- `/shop`, `/name-color`, `/custom-role`: see above. Replies are private.

- `/points [member]`: total, where it came from, and how to earn more
- `/points-leaderboard`: top 10
- `/give-points` and `/tournament-points`: need Discord's Manage Server permission. The reply is
  public. A placing also gives the points for playing. To fix a mistake, use `/give-points`
  with a negative amount.

## Going live, in this order

1. Create the table: `npx wrangler d1 migrations apply xgen-invite-challenge --remote`
2. Discord developer portal → XGeN → **Bot** → turn on **Message Content Intent**. Until it's
   on, clips wait and are counted later.
3. Merge to `main`. Cloudflare deploys it, and the bot registers the commands within a minute.
4. In `#queue`, run `/webhooks add` with `https://xgenesports.com/api/neatqueue`. NeatQueue
   replies with a secret.
5. Save that secret: `npx wrangler secret put NEATQUEUE_SECRET`. Match results are refused
   until this is done, and NeatQueue doesn't resend them. Running `/webhooks add` again makes
   a new secret.
