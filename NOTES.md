# Notes

Contract read from the kit (RULES.txt, competition.yaml,
protocol.schema.json, sdk/makefun-bars.ts, baselines): 7 symbols
(FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), hourly bars, final
window 72 bars after the 2026-12-19T00:00Z deadline, capital 10,000
USDC, long only, max weight 25%/name, max 10 positions / 16 orders
per bar, fee 10 bps + slippage 5 bps + pool impact, orders decided on
bar k fill at bar k+1 open, min 8 trades, max drawdown 25%, prize
requires beating the equal-weight buy-and-hold baseline. Exact PnL
ties go to the earlier receipt, so no size tie-break to optimise;
code is kept lean anyway (one self-contained file, no vendor copy).

Grounding / simulation: the kit dataset (136-bar dev window) and the
kit grader were NOT run in this session — an execution-risk warning
on the initial directory listing barred running kit code, unpacking
the dataset, and git commands in the pre-existing work repo (see the
builder report). Instead the actual `main.ts` was driven from a
neutral cwd (/tmp) by a synthetic harness written for this entry:
correlated hourly paths for the 7 symbols (majors ~0.7–0.9%/h vol,
RAY 1.5%, memecoins 2.5%), fills at next open with 15 bps/side cost,
flatten at the end, 100 seeded paths per scenario, PnL in USDC on
10,000:

- Pure random walk: bot mean +32 / median +46, buy-and-hold mean
  +87 / median +96, beat B&H 46/100, ~21 trades, median max DD 8.0%
  (p90 13.0%). Active rotation cannot beat B&H without persistence;
  the drag is costs, cash held, and concentration.
- Persistent drift (per-symbol drift redrawn every 24h): bot mean
  +942 / median +583 vs B&H +439 / +351, beat B&H 79/100, ~20
  trades, median max DD 7.4% (p90 12.5%).
- Common uptrend with dispersed drift: bot mean +2,721 vs B&H
  +1,578, beat B&H 94/100, median max DD 4.1%.

Revision pass (v1 -> v2, same seeds): a first run exposed dust
positions being re-sold every bar (~202 trades) — sells now skip
sub-min-notional positions; target weight 23.5% -> 24.2% (less cash
drag, still under the 25% cap); stop 85% -> 80% of cost (fewer
whipsaw exits); breadth rule softened (keep 4 unless breadth < 0.3);
a capped raw-return term added to the z-score ranking so quiet
majors do not always win the tilt. A 12-bar rebalance variant was
also simulated: better under persistent drift (diff vs B&H +619 vs
+504) but worse in a random walk (-94 vs -55) and more trades
(~25); 18 bars kept as the robust middle, since hourly crypto
momentum persistence is uncertain and parameters were not fitted to
the dev window (avoiding overfit to one 136-bar sample).

Risks: pool-impact cost on memecoin top-ups is not in the synthetic
fills (real depth unknown here); max_slippage_bps=1000 may reject
orders on gap opens (rotation then waits for the next rebalance,
stop sells retry while the condition holds); if the final window is
a sharp V-recovery after a downtrend, the breadth/cash tilt lags
buy-and-hold. Trade count (~20) and drawdown (p90 ~13%) sit well
inside the guardrails in simulation.
