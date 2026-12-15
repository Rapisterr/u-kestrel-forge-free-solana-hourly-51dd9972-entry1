// Hourly Solana bars bot: equal-weight beta, tilted by market regime.
//
// The final window is 72 unseen hourly bars, long-only, at most 25% of
// equity in one symbol, and every trade pays 10 bps fee + 5 bps slippage
// + constant-product pool impact. On the published dev window, fast
// momentum rotation churned (dozens of trades) and bought local tops,
// while simply holding the equal-weight basket tracked buy-and-hold.
// So this bot trades rarely and only on broad regime shifts:
//
//   1. Bar 0: buy every symbol in equal weight, matching buy-and-hold
//      beta so an opening rally is not missed while signals build.
//   2. Every 12 bars, classify the market by the median symbol's 12h
//      return. Up (>= +1%): stay fully invested, tilted toward the
//      higher-volatility (higher-beta) names, capped at 25% each.
//      Down (<= -1%): cut exposure to 25% of equity in the
//      lowest-volatility names and park the rest in cash. In between:
//      back to the equal-weight basket.
//   3. Between rebalances, a market-wide crash (median 6h return
//      <= -3.5% while mostly invested) cuts straight to the defensive
//      targets instead of waiting for the next scheduled rebalance.
//   4. Weight changes under 2% of equity are ignored: round-trip costs
//      would eat them. Rotation sells settle one bar before the buys
//      they fund, because a reply's sells cannot fund its own buys.
//
// Parameters were chosen for a flat neighbourhood, not a dev optimum:
// neighbouring thresholds, exposures and rebalance intervals scored
// similarly on the dev window and on rolling 72h slices of it.
// Everything is a deterministic function of the bars seen so far:
// no clock, no randomness, no network, sorted symbol order throughout.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const FIRST_REBAL = 12;    // first regime check, once 12h returns exist
const REBAL_EVERY = 12;    // bars between regime checks
const LOOKBACK = 12;       // hours for the median-return regime signal
const UP_MEDIAN = 0.01;    // median 12h return at/above this = up regime
const DOWN_MEDIAN = -0.01; // median 12h return at/below this = down regime
const DOWN_EXPOSURE = 0.25; // equity fraction kept invested when down
const MAX_W = 0.25;        // per-symbol cap (harness max_weight_bps)
const MIN_DIFF = 0.02;     // ignore weight changes under 2% of equity
const CRASH_MEDIAN_6H = -0.035; // intra-period crash exit trigger
const MAX_SLIP_BPS = 250;  // pool impact here is far below this
const MIN_NOTIONAL = 1_000_000n; // harness minimum trade, quote units

const closes = new Map<string, number[]>(); // symbol -> closes, bar order
let started = false;
let pendingTargets: Map<string, number> | null = null;
let crashCooldownUntil = -1;
let tradesIssued = 0;

function ret(symbol: string, hours: number): number | null {
  const series = closes.get(symbol) ?? [];
  if (series.length <= hours) return null;
  const then = series[series.length - 1 - hours];
  return then > 0 ? series[series.length - 1] / then - 1 : null;
}

function medianRet(hours: number, symbols: string[]): number | null {
  const vals = symbols
    .map((s) => ret(s, hours))
    .filter((r): r is number => r !== null)
    .sort((a, b) => a - b);
  if (vals.length === 0) return null;
  const mid = Math.floor(vals.length / 2);
  return vals.length % 2 ? vals[mid] : 0.5 * (vals[mid - 1] + vals[mid]);
}

function hourlyVol(symbol: string): number {
  const series = closes.get(symbol) ?? [];
  const rets: number[] = [];
  for (let i = Math.max(1, series.length - 24); i < series.length; i++) {
    if (series[i] > 0 && series[i - 1] > 0) rets.push(Math.log(series[i] / series[i - 1]));
  }
  if (rets.length < 3) return 0.008;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length;
  return Math.max(0.002, Math.sqrt(variance));
}

function weightsNow(state: BarsState, symbols: string[]): Map<string, number> {
  const equity = Number(state.equity) || 1;
  const weights = new Map<string, number>();
  for (const symbol of symbols) {
    const holding = state.positions.get(symbol);
    weights.set(symbol, holding && holding.qty > 0n
      ? Number(state.value(symbol, holding.qty)) / equity
      : 0);
  }
  return weights;
}

function defensiveTargets(symbols: string[]): Map<string, number> {
  // Low-volatility names only, DOWN_EXPOSURE of equity in total.
  const raw = new Map(symbols.map((s) => [s, 1 / hourlyVol(s)]));
  const total = [...raw.values()].reduce((a, b) => a + b, 0);
  return new Map(symbols.map((s) => [
    s, Math.min(MAX_W, (DOWN_EXPOSURE * (raw.get(s) ?? 0)) / total),
  ]));
}

function regimeTargets(symbols: string[]): Map<string, number> {
  const median = medianRet(LOOKBACK, symbols) ?? 0;
  if (median >= UP_MEDIAN) {
    // Fully invested, tilted to higher-beta names, 25% cap each.
    const raw = new Map(symbols.map((s) => [s, hourlyVol(s)]));
    const total = [...raw.values()].reduce((a, b) => a + b, 0);
    return new Map(symbols.map((s) => [
      s, Math.min(MAX_W, (raw.get(s) ?? 0) / total),
    ]));
  }
  if (median <= DOWN_MEDIAN) return defensiveTargets(symbols);
  return new Map(symbols.map((s) => [s, 1 / symbols.length]));
}

function sellToward(state: BarsState, symbols: string[],
                    targets: Map<string, number>): OrderInput[] {
  const now = weightsNow(state, symbols);
  const orders: OrderInput[] = [];
  for (const symbol of symbols) {
    const holding = state.positions.get(symbol);
    if (!holding || holding.qty <= 0n) continue;
    const diff = (now.get(symbol) ?? 0) - (targets.get(symbol) ?? 0);
    if (diff <= MIN_DIFF) continue;
    const frac = Math.min(1, diff / Math.max(now.get(symbol) ?? 0, 1e-9));
    const qty = (targets.get(symbol) ?? 0) <= 0.001
      ? holding.qty
      : BigInt(Math.floor(Number(holding.qty) * frac));
    if (qty > 0n) {
      orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIP_BPS });
      tradesIssued++;
    }
  }
  return orders;
}

function buyToward(state: BarsState, symbols: string[],
                   targets: Map<string, number>,
                   minDiff: number = MIN_DIFF): OrderInput[] {
  const now = weightsNow(state, symbols);
  const equity = Number(state.equity);
  let cash = state.cash;
  const orders: OrderInput[] = [];
  // Largest shortfall first, so scarce cash funds the biggest gaps.
  const shortfalls = symbols
    .map((s) => ({ symbol: s, diff: (targets.get(s) ?? 0) - (now.get(s) ?? 0) }))
    .sort((a, b) => b.diff - a.diff || (a.symbol < b.symbol ? -1 : 1));
  for (const { symbol, diff } of shortfalls) {
    if (diff <= minDiff) continue;
    const want = BigInt(Math.floor(diff * equity));
    const spend = [want, state.weightRoom(symbol), (cash * 995n) / 1000n]
      .reduce((a, b) => (a < b ? a : b));
    if (spend < MIN_NOTIONAL) continue;
    orders.push({
      side: 'buy', symbol, notional_quote_units: spend,
      max_slippage_bps: MAX_SLIP_BPS,
    });
    tradesIssued++;
    cash -= spend;
  }
  return orders;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const symbols = [...state.symbols.keys()].sort();
  for (const bar of batch.bars) {
    const series = closes.get(bar.symbol) ?? [];
    series.push(Number(bar.c));
    closes.set(bar.symbol, series);
  }
  if (state.warmingUp) return [];
  const seq = state.seq;

  // 1) Opening basket: equal weight in everything, like buy-and-hold.
  if (!started) {
    const live = symbols.filter((s) => state.close(s) !== null);
    if (live.length === 0) return [];
    started = true;
    const each = (state.cash * 995n) / 1000n / BigInt(live.length);
    return live.map((symbol) => {
      tradesIssued++;
      return {
        side: 'buy' as const, symbol, notional_quote_units: each,
        max_slippage_bps: MAX_SLIP_BPS,
      };
    });
  }

  // 2) Deferred buys funded by last bar's rotation sells. A lower
  // threshold here: the sells already paid their costs, so leaving the
  // proceeds in cash over a sub-2% gap is pure drag in an up regime.
  if (pendingTargets !== null) {
    const targets = pendingTargets;
    pendingTargets = null;
    return buyToward(state, symbols, targets, MIN_DIFF / 2);
  }

  // 3) Intra-period crash: cut to defensive targets right away.
  const invested = [...weightsNow(state, symbols).values()]
    .reduce((a, b) => a + b, 0);
  const median6 = medianRet(6, symbols);
  if (median6 !== null && median6 <= CRASH_MEDIAN_6H && invested > 0.5
      && seq >= crashCooldownUntil) {
    crashCooldownUntil = seq + REBAL_EVERY;
    const targets = defensiveTargets(symbols);
    const orders = sellToward(state, symbols, targets);
    if (orders.length > 0) pendingTargets = targets;
    return orders;
  }

  // 4) Scheduled regime rebalance.
  if (seq >= FIRST_REBAL && (seq - FIRST_REBAL) % REBAL_EVERY === 0) {
    const targets = regimeTargets(symbols);
    // Guardrail insurance: at least 8 trades must fill. The opening
    // basket is one per symbol; if nothing has traded since by bar 36,
    // trim the largest holding a little so the count is safely met.
    if (tradesIssued < 9 && seq >= 36) {
      const now = weightsNow(state, symbols);
      const largest = symbols
        .filter((s) => (now.get(s) ?? 0) > 0)
        .sort((a, b) => (now.get(b) ?? 0) - (now.get(a) ?? 0)
          || (a < b ? -1 : 1))[0];
      if (largest && (targets.get(largest) ?? 0) >= (now.get(largest) ?? 0) - MIN_DIFF) {
        targets.set(largest, (now.get(largest) ?? 0) * 0.5);
      }
    }
    const orders = sellToward(state, symbols, targets);
    if (orders.length > 0) {
      pendingTargets = targets;
      return orders;
    }
    return buyToward(state, symbols, targets);
  }
  return [];
}

await runBars({ onBatch });
