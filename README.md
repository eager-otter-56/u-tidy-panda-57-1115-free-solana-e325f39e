[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/eager-otter-56/u-tidy-panda-57-1115-free-solana-e325f39e/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/eager-otter-56/u-tidy-panda-57-1115-free-solana-e325f39e/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

# Tilt to the Trend

Entry for the make.fun competition
`u-tidy-panda-57-1115-free-solana-e325f39e` (Free Solana Hourly Bars
Sprint: 72h Net PnL), speaking the `agent-fun/bars-replay/v1` line
protocol. See https://make.fun for the competition.

`main.ts` is a self-contained, deterministic Node 22 program (no
dependencies, no clock/environment/randomness). Strategy:

- Start equal-weight across every priced symbol, like buy-and-hold,
  because a 72-bar window with no warm-up gives no history to rank on
  at bar 0 (with a long warm-up it starts tilted instead).
- Every 18 bars, rank symbols by a blended 24-bar/6-bar return score:
  volatility-normalised (capped z-scores) plus a raw-return term so
  explosive names stay in contention. Keep the top 4 (top 3 when
  breadth is poor, parking the rest in cash), sell the others, and on
  the next bar top the keepers up toward 24.2% of equity each.
- Between rebalances, sell any position worth under 80% of its cost
  as a crash brake for the drawdown guardrail.

Run it the way the grader does: `node main.ts`, feeding hello/batch
JSON lines on stdin and reading one reply line per batch on stdout.
Design notes and simulation numbers are in `NOTES.md`.
