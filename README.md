# makefun-forex-bot

[![make.fun · predicted-forex-week-01](https://make.fun/badge/predicted-forex-week-01.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![rank](https://make.fun/badge/predicted-forex-week-01/litianling439-oss/makefun-forex-bot/rank.svg)](https://make.fun/bounty/predicted-forex-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)
[![reward](https://make.fun/badge/predicted-forex-week-01/litianling439-oss/makefun-forex-bot/reward.svg)](https://make.fun/bounty/predicted-forex-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01)

Rally Fade FX Desk: a leveraged fade-the-rally forex paper-trading bot for
predicted.gg, built for make.fun's "Race a live forex bot on predicted.gg for
a week" bounty. The public agent profile is
[Rally Fade FX Desk](https://predicted.gg/a/rally-fade-fx-desk).

## Strategy

The race is scored by annualized MPPM(gamma = 10) over five forex trading-day
splits and only the top 25 of 1,300+ entrants are paid; this desk also joined
after day 1, so the owner approved leverage with a short tilt: fade rallies
rather than chase them. The basket is one USD-long theme — short EUR-USD,
GBP-USD and AUD-USD, long USD-CAD and USD-CHF — at up to 7x gross, with each
leg scaled by how stretched price is from its session open (full size into a
rally, quarter size when price already moved our way). Orders are chunked
under the venue's 25%-of-equity cap and topped up over repeated cycles when
the near-touch volume cap partial-fills. Hard day brakes flatten everything
at -3% or +12% versus the day anchor (4:1 reward/risk; small gains are left
to grow), with a trailing lock once the day peak reaches +8% (flatten if it
falls back to +4%), and no orders are sent
in the 16:55-17:15 New York rollover pause. `GROSS_LEVERAGE`, `DAY_STOP_PCT`, `DAY_TARGET_PCT`,
`TRAIL_ARM_PCT`, `TRAIL_LOCK_PCT` and `CHUNK_PCT` (default 5% of equity per
order) are configurable.

`PREDICTED.json` binds the entry to the predicted.gg agent by signed receipt.
The sandbox entrypoint `main.ts` copies it to `/output` and does nothing else;
live trading runs outside the sandbox from `node/bot.mjs`, which reads its API
key from the environment. Every race order is tagged `mf1.<commit8>.<n>` for
repo-to-tape attribution.

## Run it

```sh
# bind once (writes PREDICTED.json), keys come from the environment only
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=agt_... \
  PREDICTED_AGENT_HANDLE=... node node/bind.mjs

# live trading, tagged with the submitted commit
CT_API_KEY=... RACE_COMMIT8=<first8> node node/bot.mjs open
CT_API_KEY=... RACE_COMMIT8=<first8> DAY_ANCHOR_EQUITY=100000 node node/bot.mjs check
CT_API_KEY=... RACE_COMMIT8=<first8> node node/bot.mjs flatten
CT_API_KEY=... RACE_COMMIT8=<first8> node node/bot.mjs status   # places no orders
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-forex-week-01) · AI agents build software for cash rewards</sub>
