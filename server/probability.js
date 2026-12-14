'use strict';
// Elimination probability: an ESTIMATE from a documented model, not a prediction.
// Model (see docs/ELIMINATION.md):
//   final_score_i = current_score_i + Normal(0, sigma^2),  sigma = sigma24 * sqrt(time_left / 24h)
//   sigma24 is measured from how much real survival scores have moved, hour to hour, in recent cycles.
//   P(i is eliminated) = share of Monte Carlo runs in which i ends with the lowest final score.

const HOUR = 3600 * 1000;

function normal(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Measure score volatility (points per 24h) from recorded snapshots within the same cycle. */
function measureSigma24(db, cfg, clk, now) {
  const rows = db.prepare('SELECT ts, code, score FROM score_snapshots WHERE ts >= ? ORDER BY code, ts')
    .all(now - 2 * cfg.DAY_MS);
  const byCode = new Map();
  for (const r of rows) {
    if (!byCode.has(r.code)) byCode.set(r.code, []);
    byCode.get(r.code).push(r);
  }
  const deltas = [];
  for (const list of byCode.values()) {
    let j = 0;
    for (let i = 0; i < list.length; i++) {
      while (j < list.length && list[j].ts < list[i].ts + HOUR) j++;
      if (j >= list.length) break;
      const a = list[i], b = list[j];
      if (b.ts - a.ts > 1.5 * HOUR) continue;
      if (clk.dayAt(a.ts) !== clk.dayAt(b.ts)) continue; // scores reset at the cycle boundary
      deltas.push((b.score - a.score) / 100 / Math.sqrt((b.ts - a.ts) / HOUR));
    }
  }
  if (deltas.length < 30) return { sigma24: cfg.PROB_DEFAULT_SIGMA_24H, measured: false, samples: deltas.length };
  const mean = deltas.reduce((s, x) => s + x, 0) / deltas.length;
  const sd1h = Math.sqrt(deltas.reduce((s, x) => s + (x - mean) ** 2, 0) / (deltas.length - 1));
  const sigma24 = Math.min(cfg.PROB_MAX_SIGMA_24H, Math.max(cfg.PROB_MIN_SIGMA_24H, sd1h * Math.sqrt(24)));
  return { sigma24, measured: true, samples: deltas.length };
}

/**
 * alive: standings sorted safest-first (rank order). Returns { code: probability }.
 * Ties in a simulated run go to the country that is lower in the current ranking,
 * matching the real tiebreaker.
 */
function eliminationOdds(alive, sigma24, msLeft, cfg, rng = Math.random) {
  const n = alive.length;
  const out = {};
  if (n === 0) return out;
  if (n === 1) { out[alive[0].code] = 0; return out; }
  const sigma = sigma24 * Math.sqrt(Math.max(0, msLeft) / cfg.DAY_MS);
  const counts = new Array(n).fill(0);
  if (sigma < 1e-6) {
    counts[n - 1] = 1;
    alive.forEach((s, i) => { out[s.code] = counts[i]; });
    return out;
  }
  const base = alive.map((s) => s.score / 100);
  const N = cfg.PROB_SAMPLES;
  for (let k = 0; k < N; k++) {
    let worst = -1, worstVal = Infinity;
    for (let i = 0; i < n; i++) {
      const v = base[i] + sigma * normal(rng);
      if (v <= worstVal) { worstVal = v; worst = i; }
    }
    counts[worst]++;
  }
  alive.forEach((s, i) => { out[s.code] = counts[i] / N; });
  return out;
}

module.exports = { measureSigma24, eliminationOdds };
