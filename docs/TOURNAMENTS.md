# Tournaments

## Reminders

NeatQueue runs the weekly 2v2 tournaments in #tournaments. An hour before each one, the XGeN bot
posts a reminder with a countdown and how to sign up. It doesn't ping anyone, and posts once per
tournament. If the bot is down at that moment, it posts as soon as it's back, up to the start time.

Settings, in `wrangler.toml`:

| Setting | Now | What it does |
| --- | --- | --- |
| `TOURNAMENT_REMINDER_CHANNEL_ID` | #general | Where the reminder goes. Empty turns reminders off |
| `TOURNAMENTS_CHANNEL_ID` | #tournaments | The sign-up channel the reminder links to |
| `TOURNAMENT_NAME` | `XGeN 2v2` | The exact name in NeatQueue, for finding results. Empty turns automatic points off |
| `TOURNAMENT_DAYS` | `Fri,Sat` | Days, in `TIME_ZONE` |
| `TOURNAMENT_HOUR` | `19` | Start hour, 0 to 23, in `TIME_ZONE` |

The bot can't see NeatQueue's schedule. If a tournament moves or is canceled there, change it here too.

## Points

Every day from noon Eastern the bot looks for finished tournaments with that name from #tournaments,
then checks 10 members a minute for their placement. Both teammates get 250 for playing, plus
1,000 / 600 / 300 for 1st / 2nd / 3rd. Nobody can be paid twice for the same tournament.

- The results are public on neatqueue.com, so no secret is needed.
- A tournament that isn't finished by noon is picked up the next day.
- Someone who has left the server by then doesn't get points.
- `/tournament-points` is only for special events. Using it for a weekly tournament would pay twice.
- Progress is in the `meta` table under `tournament_points`.
