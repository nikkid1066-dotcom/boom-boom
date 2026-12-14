'use strict';
const test = require('node:test');
const assert = require('node:assert');
const cfg = require('../server/config');
const { eliminationOdds } = require('../server/probability');

function seeded(seed) { // mulberry32
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const alive = [{ code: 'A', score: 6000 }, { code: 'B', score: 4000 }, { code: 'C', score: 3900 }];

test('odds sum to 1 and favour the lowest score', () => {
  const o = eliminationOdds(alive, 8, cfg.DAY_MS / 2, cfg, seeded(1));
  assert.ok(Math.abs(o.A + o.B + o.C - 1) < 1e-9);
  assert.ok(o.C > o.B && o.B > o.A);
});

test('at the deadline the current last place is certain', () => {
  const o = eliminationOdds(alive, 8, 0, cfg, seeded(1));
  assert.deepStrictEqual(o, { A: 0, B: 0, C: 1 });
});

test('more time left means more uncertainty', () => {
  const early = eliminationOdds(alive, 8, cfg.DAY_MS, cfg, seeded(2));
  const late = eliminationOdds(alive, 8, cfg.DAY_MS / 48, cfg, seeded(2));
  assert.ok(late.C > early.C);
});
