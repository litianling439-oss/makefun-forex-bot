// Rally Fade FX Desk — live forex bot for predicted-forex-week-01 (Node 22+, stdlib only).
// Owner preference: fade rallies (short into strength), leverage allowed on paper.
// Prices: Kraken public ticker (predicted.gg serves no quotes). Orders: predicted.gg
// POST /v1/orders, asset_class "fx", every race order tagged mf1.<commit8>.<n>.
//
// Strategy v1: short-tilt basket vs USD. Each cycle, compare price with the Kraken
// session open; a pair trading above its open is a rally to fade (short), a pair far
// below its open is covered back toward flat. Gross target ~6x equity split across
// EUR/GBP/AUD shorts and USD-CAD/USD-CHF longs (all one USD-long theme, sized so a
// 0.5% adverse day costs ~3% of equity, far from the 5% margin liquidation zone).
// Hard brakes (owner: high reward/risk, do not run at a small profit):
// flatten at -3% vs the day anchor, lock the split only at +12% (4:1), with a
// trailing lock — once the day peak reaches +8%, flatten if it falls back to
// +4%. Small gains are left to grow.
//
// Strategy v2 (revision after checking the live board: day-1 leader +8.5%, 25th
// +0.39%, and this desk missed day 1 flat): gross raised to 7x, and each leg is
// scaled by how far price sits from its session open in the fade direction —
// full size only when the pair is actually stretched (short legs when price is
// above open, USD-long legs when USD-CAD/CHF are below open), half size at the
// open, quarter size when already moving our way (do not chase). A `check` mode
// enforces the day brakes against an anchor file, and `open` refuses to trade in
// the 16:55-17:15 New York rollover pause. Volume-cap partial fills are topped
// up over repeated cycles a minute apart instead of hammering one minute's cap.

import { readFileSync, writeFileSync } from 'node:fs';

const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const GROSS = Number(process.env.GROSS_LEVERAGE || '7');
const DAY_STOP = Number(process.env.DAY_STOP_PCT || '3');
const DAY_TARGET = Number(process.env.DAY_TARGET_PCT || '12');
const TRAIL_ARM = Number(process.env.TRAIL_ARM_PCT || '8');
const TRAIL_LOCK = Number(process.env.TRAIL_LOCK_PCT || '4');
const CHUNK_PCT = Number(process.env.CHUNK_PCT || '5');

// symbol -> signed weight of gross (negative = short the pair)
const BASKET = {
  'EUR-USD.KRAKEN': -0.30,
  'GBP-USD.KRAKEN': -0.25,
  'AUD-USD.KRAKEN': -0.20,
  'USD-CAD.KRAKEN': 0.15,
  'USD-CHF.KRAKEN': 0.10,
};

let seq = Math.floor(Date.now() / 1000);
const nextId = () => `mf1.${COMMIT8}.${++seq}`;

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    signal: AbortSignal.timeout(30000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function krakenPrices(symbols) {
  const pairs = symbols.map((s) => s.slice(0, 7).replace('-', ''));
  const res = await fetch(`https://api.kraken.com/0/public/Ticker?assetVersion=1&pair=${pairs.join(',')}`);
  const doc = await res.json();
  if (!doc.result) throw new Error('Kraken ticker failed');
  const out = {};
  for (const s of symbols) {
    const t = doc.result[s.slice(0, 7).replace('-', '/')];
    if (!t) continue;
    out[s] = { mid: (Number(t.a[0]) + Number(t.b[0])) / 2, open: Number(t.o), high: Number(t.h[0]), low: Number(t.l[0]) };
  }
  return out;
}

function unitUsd(symbol, price) {
  const [base, quote] = symbol.split('.')[0].split('-');
  if (quote === 'USD') return price;
  if (base === 'USD') return 1;
  throw new Error(`no USD side: ${symbol}`);
}

async function place(symbol, side, notionalUsd, price, exactQty = null) {
  // One order may open/add at most 25% of equity; caller chunks. qty in base ccy.
  // exactQty (the venue's own qty string) closes a position with no dust left.
  const qty = exactQty ?? (notionalUsd / unitUsd(symbol, price)).toFixed(2);
  const body = {
    client_order_id: nextId(), symbol, asset_class: 'fx', side,
    type: 'market', qty: String(qty).replace(/^-/, ''), time_in_force: 'gtc',
  };
  const r = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  let o = r.order ?? {};
  // The accept receipt reports filled_qty 0; fills land a beat later. Poll the
  // order so chunk sizing sees the real fill instead of stopping after one chunk.
  for (let i = 0; i < 10 && o.id && !(Number(o.filled_qty) > 0) && o.status !== 'cancelled' && o.status !== 'rejected'; i++) {
    await new Promise((res) => setTimeout(res, 700));
    const got = await api(`/v1/orders/${o.id}`);
    o = got.order ?? got;
  }
  console.log(`${side} ${body.qty} ${symbol} id=${body.client_order_id} status=${o.status} filled=${o.filled_qty ?? '?'}`);
  return o;
}

/** Fade scale 0.25..1: stretched against us = full size, already our way = quarter. */
function fadeScale(weight, px) {
  const stretch = ((px.mid - px.open) / px.open) * (weight < 0 ? 1 : -1); // >0 = rally to fade
  if (stretch >= 0.0015) return 1;
  if (stretch >= 0.0005) return 0.8;
  if (stretch >= -0.0005) return 0.5;
  if (stretch >= -0.0015) return 0.35;
  return 0.25;
}

/** True during the 16:55-17:15 America/New_York rollover pause (no orders taken). */
function inRolloverPause(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour').value);
  const m = Number(parts.find((p) => p.type === 'minute').value);
  const t = h * 60 + m;
  return t >= 16 * 60 + 55 && t < 17 * 60 + 15;
}

async function flattenAll(positions, prices) {
  for (const [symbol, p] of positions) {
    const qty = Number(p.qty);
    if (!qty) continue;
    const price = prices[symbol]?.mid ?? 1;
    try {
      await place(symbol, qty > 0 ? 'sell' : 'buy', Math.abs(qty) * unitUsd(symbol, price), price, p.qty);
    } catch (err) {
      console.error(`${symbol} close refused, retry next cycle: ${err.message.slice(0, 200)}`);
    }
  }
}

async function main() {
  if (!KEY) throw new Error('CT_API_KEY missing');
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const mode = process.argv[2] || 'status';
  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity);
  const positions = new Map((posList.items ?? []).map((p) => [p.symbol, p]));
  console.log(`equity=${equity} cash=${account.cash} positions=${[...positions.values()].map((p) => `${p.symbol}:${p.qty}`).join(' ') || 'flat'}`);
  if (mode === 'status') return;

  const symbols = Object.keys(BASKET);
  const prices = await krakenPrices(symbols);
  for (const s of symbols) console.log(s, prices[s]);

  if (mode === 'flatten') {
    await flattenAll(positions, prices);
    return;
  }

  if (mode === 'check') {
    // Day brakes vs anchor equity passed as DAY_ANCHOR_EQUITY (set at day open).
    const anchor = Number(process.env.DAY_ANCHOR_EQUITY || '100000');
    const dayPct = ((equity - anchor) / anchor) * 100;
    // Trailing lock state: day peak % vs this anchor, persisted across runs.
    let peakPct = dayPct;
    try {
      const st = JSON.parse(readFileSync('.bot-peak.json', 'utf8'));
      if (st.anchor === anchor) peakPct = Math.max(st.peakPct ?? dayPct, dayPct);
    } catch { /* first check of the day */ }
    try { writeFileSync('.bot-peak.json', JSON.stringify({ anchor, peakPct })); } catch { /* read-only cwd */ }
    console.log(`day anchor=${anchor} dayPct=${dayPct.toFixed(3)}% peak=${peakPct.toFixed(3)}% stop=-${DAY_STOP}% target=+${DAY_TARGET}% trailArm=+${TRAIL_ARM}% trailLock=+${TRAIL_LOCK}%`);
    if (dayPct <= -DAY_STOP || dayPct >= DAY_TARGET || (peakPct >= TRAIL_ARM && dayPct <= TRAIL_LOCK)) {
      console.log('brake hit: flattening to lock the split');
      await flattenAll(positions, prices);
    }
    return;
  }

  if (mode === 'open') {
    if (inRolloverPause()) { console.log('rollover pause: no orders'); return; }
    for (const [symbol, weight] of Object.entries(BASKET)) {
      const px = prices[symbol];
      if (!px) continue;
      const scale = fadeScale(weight, px);
      const targetUsd = equity * GROSS * weight * scale; // signed, fade-scaled
      console.log(`${symbol} weight=${weight} fadeScale=${scale} targetUsd=${targetUsd.toFixed(0)}`);
      const cur = positions.get(symbol);
      const curUsd = cur ? Number(cur.qty) * unitUsd(symbol, px.mid) : 0;
      let delta = targetUsd - curUsd;
      // chunk into <=5% equity orders (venue cap 25%; small slices stay under
        // the per-minute volume cap and top up cleanly over repeated cycles)
      while (Math.abs(delta) > equity * 0.02) {
        const chunk = Math.sign(delta) * Math.min(Math.abs(delta), equity * CHUNK_PCT / 100);
        let o;
        try {
          o = await place(symbol, chunk > 0 ? 'buy' : 'sell', Math.abs(chunk), px.mid);
        } catch (err) {
          // Volume cap / session closed: this leg waits for the next cycle,
          // the other legs still get their turn.
          console.error(`${symbol} order refused, leg deferred: ${err.message.slice(0, 200)}`);
          break;
        }
        const filledUsd = Number(o.filled_qty ?? 0) * unitUsd(symbol, px.mid);
        if (!(filledUsd > 0)) break; // volume cap exhausted this minute; next cycle tops up
        delta -= Math.sign(chunk) * filledUsd;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    return;
  }
  throw new Error(`unknown mode ${mode} (status|open|flatten)`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
