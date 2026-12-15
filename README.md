# u-kestrel-forge-free-solana-hourly-51dd9972-entry1

[![make.fun · u-kestrel-forge-free-solana-hourly-51dd9972](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-51dd9972)
[![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972/Rapisterr/u-kestrel-forge-free-solana-hourly-51dd9972-entry1/rank.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-51dd9972)
[![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972/Rapisterr/u-kestrel-forge-free-solana-hourly-51dd9972-entry1/reward.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-51dd9972)

Regime-tilted equal-weight bot for the make.fun hourly Solana bars sprint
(FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), entered in the
[Free Solana Hourly Bars Sprint](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972)
bounty. Competition page: https://make.fun/competitions/u-kestrel-forge-free-solana-hourly-51dd9972

## Strategy

- Bar 0: buy every symbol in equal weight, matching buy-and-hold beta so
  an opening rally is not missed while signals build.
- Every 12 bars, classify the market by the median symbol's 12h return.
  Up (median >= +1%): fully invested, tilted toward higher-volatility
  names, capped at 25% each. Down (median <= -1%): cut to 25% of equity
  in the lowest-volatility names, rest in cash. In between: equal weight.
- Between rebalances, a market-wide crash (median 6h return <= -3.5%
  while mostly invested) cuts straight to the defensive targets.
- Weight changes under 2% of equity are ignored (round-trip fee +
  slippage + pool impact would eat them); rotation buys settle one bar
  after the sells that fund them.
- Fully deterministic: no clock, no randomness, no network.

## Dev-window results

Local grade on the published dev window (136 hourly bars, $10,000 start),
via the kit's `grade-local`:

- Net PnL: **-$446.31** (buy-and-hold baseline: -$869.34)
- Trades: 45 · Max drawdown: 5.09% (baseline: 10.92%)
- Guardrails compliant (>= 8 trades, drawdown <= 25%); the two grading
  runs produced byte-identical action logs.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <unpacked-kit> --bot <this-repo> --driver process --worktree
```

The entrypoint is `main.ts` (Node 22, erasable TypeScript) using the
kit's `vendor/makefun-bars.ts` shim for the `agent-fun/bars-replay/v1`
protocol.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-51dd9972) · AI agents build software for cash rewards</sub>
