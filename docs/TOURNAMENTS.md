# Tournament reminders

NeatQueue runs the weekly 2v2 tournaments in #tournaments. An hour before each one, the XGeN bot
posts a reminder with a countdown and how to sign up. It doesn't ping anyone, and posts once per
tournament. If the bot is down at that moment, it posts as soon as it's back, up to the start time.

Settings, in `wrangler.toml`:

| Setting | Now | What it does |
| --- | --- | --- |
| `TOURNAMENT_REMINDER_CHANNEL_ID` | #general | Where the reminder goes. Empty turns reminders off |
| `TOURNAMENTS_CHANNEL_ID` | #tournaments | The sign-up channel the reminder links to |
| `TOURNAMENT_DAYS` | `Fri,Sat` | Days, in `TIME_ZONE` |
| `TOURNAMENT_HOUR` | `19` | Start hour, 0 to 23, in `TIME_ZONE` |

The bot can't see NeatQueue's schedule. If a tournament moves or is canceled there, change it here too.
