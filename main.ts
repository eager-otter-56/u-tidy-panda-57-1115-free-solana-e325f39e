// Tilt to the Trend: equal-weight start, then rotate into the strongest
// risk-adjusted hourly trends every 18 bars. Self-contained speaker of
// agent-fun/bars-replay/v1 (newline JSON on stdin/stdout), deterministic:
// no clock, no environment, no randomness.
//
// Why this shape for a 72-bar final window with no warm-up assumed:
//  - Bar 0 there is no history to rank on, so start exactly like the
//    buy-and-hold baseline (equal slice of every priced symbol) instead of
//    sitting in cash while the window moves.
//  - Every 18 bars, rank by blended 24-bar / 6-bar return divided by
//    realised hourly volatility (a Sharpe-like score, capped), keep the
//    top names, sell the rest, and top the keepers up toward 24.2% of
//    equity each (under the 25% weight cap, with room for the fill bar).
//  - Breadth scales exposure: when few symbols trend up, hold fewer names
//    and keep the rest in cash, which is how a long-only book beats
//    buy-and-hold in a falling window.
//  - A position worth under 80% of its cost is sold between rebalances
//    (crash brake for the 25% drawdown guardrail).
// Orders fill at the next bar's open; a sell's proceeds cannot fund a buy
// in the same reply, so rotation buys are sent on the following bar.

import { createInterface } from 'node:readline';

interface Sym { symbol: string; price_scale: number; qty_scale: number }
interface Bar { symbol: string; c: string }
interface Pos { symbol: string; qty: string; cost_quote_units: string }
interface Account { cash_quote_units: string; positions: Pos[]; equity_quote_units: string }
interface Hello {
  type: 'hello'; symbols: Sym[]; warmup_bars?: number;
  capital: { quote_scale: number; quote_units: string };
  caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number };
  fees: { min_notional_quote_units: string };
}
interface Batch { type: 'batch'; seq: number; bars: Bar[]; account: Account }
interface Done { type: 'done'; seq: number; account: Account }
type Order =
  | { side: 'buy'; client_id: string; symbol: string; notional_quote_units: string; max_slippage_bps: number }
  | { side: 'sell'; client_id: string; symbol: string; qty: string; max_slippage_bps: number };

const REBALANCE_EVERY = 18;
const TARGET_WEIGHT = 0.242;
const STOP_FRACTION = 0.8;
const SLIPPAGE_BPS = 1000;

let hello: Hello | null = null;
let firstTradable = 0;
let started = false;
let nextRebalance = Number.POSITIVE_INFINITY;
let pendingBuys: string[] | null = null;
let orderSeq = 0;
const closes = new Map<string, number[]>(); // raw close by batch seq, NaN when absent
const latestClose = new Map<string, bigint>();

function ret(symbol: string, seq: number, k: number): number | null {
  const s = closes.get(symbol);
  if (!s || seq - k < 0) return null;
  const now = s[seq];
  const then = s[seq - k];
  if (!Number.isFinite(now) || !Number.isFinite(then) || then <= 0) return null;
  return now / then - 1;
}

function hourlyVol(symbol: string, seq: number, k: number): number {
  const s = closes.get(symbol);
  if (!s) return 0.01;
  const rs: number[] = [];
  for (let i = Math.max(1, seq - k + 1); i <= seq; i++) {
    if (Number.isFinite(s[i]) && Number.isFinite(s[i - 1]) && s[i - 1] > 0) rs.push(Math.log(s[i] / s[i - 1]));
  }
  if (rs.length < 3) return 0.01;
  const mean = rs.reduce((a, x) => a + x, 0) / rs.length;
  const varr = rs.reduce((a, x) => a + (x - mean) * (x - mean), 0) / rs.length;
  return Math.max(Math.sqrt(varr), 0.001);
}

function score(symbol: string, seq: number): number | null {
  const avail = seq; // closes[0..seq]
  const kL = Math.min(24, avail);
  if (kL < 6) return null;
  const rL = ret(symbol, seq, kL);
  const rS = ret(symbol, seq, 6);
  if (rL === null || rS === null) return null;
  const vol = hourlyVol(symbol, seq, 24);
  const zL = Math.max(-3, Math.min(3, rL / (vol * Math.sqrt(kL) + 0.005)));
  const zS = Math.max(-3, Math.min(3, rS / (vol * Math.sqrt(6) + 0.005)));
  // A raw-return term keeps explosive names in contention: pure z-scores
  // systematically favour the quiet majors and give up the right tail.
  return 0.6 * zL + 0.4 * zS + 4 * Math.max(-0.15, Math.min(0.15, rL));
}

function ranked(seq: number): { symbol: string; score: number; rL: number }[] {
  const out: { symbol: string; score: number; rL: number }[] = [];
  for (const { symbol } of hello!.symbols) {
    const sc = score(symbol, seq);
    const rL = ret(symbol, seq, Math.min(24, seq));
    if (sc !== null && rL !== null && latestClose.has(symbol)) out.push({ symbol, score: sc, rL });
  }
  out.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  return out;
}

function positionValue(symbol: string, qty: bigint): bigint {
  const meta = hello!.symbols.find((s) => s.symbol === symbol);
  const close = latestClose.get(symbol);
  if (!meta || close === undefined) return 0n;
  const num = qty * close * 10n ** BigInt(hello!.capital.quote_scale);
  const den = 10n ** BigInt(meta.qty_scale + meta.price_scale);
  return num / den;
}

function buyOrders(account: Account, symbols: string[]): Order[] {
  const equity = Number(account.equity_quote_units);
  let cash = BigInt(account.cash_quote_units);
  const minNotional = BigInt(hello!.fees.min_notional_quote_units);
  const held = new Map(account.positions.map((p) => [p.symbol, p]));
  const orders: Order[] = [];
  for (const symbol of symbols) {
    if (orders.length >= hello!.caps.max_orders_per_bar) break;
    if (!latestClose.has(symbol)) continue;
    const pos = held.get(symbol);
    const current = pos ? Number(positionValue(symbol, BigInt(pos.qty))) : 0;
    const want = BigInt(Math.max(0, Math.floor(TARGET_WEIGHT * equity - current)));
    const spend = want < cash ? want : cash;
    if (spend < minNotional || spend <= 0n) continue;
    orders.push({ side: 'buy', client_id: `o${++orderSeq}`, symbol, notional_quote_units: spend.toString(), max_slippage_bps: SLIPPAGE_BPS });
    cash -= spend;
  }
  return orders;
}

function onBatch(batch: Batch): Order[] {
  for (const { symbol } of hello!.symbols) {
    const s = closes.get(symbol) ?? [];
    while (s.length <= batch.seq) s.push(Number.NaN);
    closes.set(symbol, s);
  }
  for (const bar of batch.bars) {
    closes.get(bar.symbol)![batch.seq] = Number(bar.c);
    latestClose.set(bar.symbol, BigInt(bar.c));
  }
  if (batch.seq < firstTradable) return [];
  const { account } = batch;

  if (!started) {
    started = true;
    nextRebalance = batch.seq + REBALANCE_EVERY;
    const priced = hello!.symbols.map((s) => s.symbol).filter((s) => latestClose.has(s));
    if (priced.length === 0) { started = false; return []; }
    // With a long warm-up there is history to rank on: start tilted.
    const rank = ranked(batch.seq);
    if (rank.length >= 4) return buyOrders(account, rank.slice(0, 4).map((r) => r.symbol));
    const n = Math.min(priced.length, hello!.caps.max_open_positions, hello!.caps.max_orders_per_bar);
    const cash = BigInt(account.cash_quote_units);
    const byWeight = (BigInt(hello!.caps.max_weight_bps) * BigInt(account.equity_quote_units)) / 10000n;
    const even = cash / BigInt(n);
    const slice = even < byWeight ? even : byWeight;
    if (slice < BigInt(hello!.fees.min_notional_quote_units)) return [];
    return priced.slice(0, n).map((symbol): Order => ({
      side: 'buy', client_id: `o${++orderSeq}`, symbol,
      notional_quote_units: slice.toString(), max_slippage_bps: SLIPPAGE_BPS,
    }));
  }

  if (pendingBuys !== null) {
    const orders = buyOrders(account, pendingBuys);
    pendingBuys = null;
    return orders;
  }

  if (batch.seq >= nextRebalance) {
    nextRebalance = batch.seq + REBALANCE_EVERY;
    const rank = ranked(batch.seq);
    if (rank.length === 0) return [];
    const breadth = rank.filter((r) => r.rL > 0).length / rank.length;
    const keepCount = breadth >= 0.3 ? 4 : 3;
    const keep = rank.slice(0, Math.min(keepCount, hello!.caps.max_open_positions)).map((r) => r.symbol);
    const sells: Order[] = account.positions
      .filter((p) => !keep.includes(p.symbol) && positionValue(p.symbol, BigInt(p.qty)) >= BigInt(hello!.fees.min_notional_quote_units))
      .slice(0, hello!.caps.max_orders_per_bar)
      .map((p): Order => ({ side: 'sell', client_id: `o${++orderSeq}`, symbol: p.symbol, qty: p.qty, max_slippage_bps: SLIPPAGE_BPS }));
    pendingBuys = keep;
    if (sells.length > 0) return sells;
    const orders = buyOrders(account, keep);
    pendingBuys = null;
    return orders;
  }

  // Crash brake between rebalances.
  const sells: Order[] = [];
  for (const p of account.positions) {
    const value = positionValue(p.symbol, BigInt(p.qty));
    if (value >= BigInt(hello!.fees.min_notional_quote_units) && Number(value) < STOP_FRACTION * Number(p.cost_quote_units)) {
      sells.push({ side: 'sell', client_id: `o${++orderSeq}`, symbol: p.symbol, qty: p.qty, max_slippage_bps: SLIPPAGE_BPS });
    }
  }
  return sells.slice(0, hello!.caps.max_orders_per_bar);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (line.trim() === '') continue;
  const msg = JSON.parse(line) as Hello | Batch | Done;
  if (msg.type === 'hello') {
    hello = msg;
    firstTradable = msg.warmup_bars ?? 0;
  } else if (msg.type === 'batch') {
    const orders = hello ? onBatch(msg) : [];
    process.stdout.write(`${JSON.stringify({ type: 'reply', seq: msg.seq, orders })}\n`);
  } else if (msg.type === 'done') {
    break;
  }
}
