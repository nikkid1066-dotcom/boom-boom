'use strict';
const test = require('node:test');
const assert = require('node:assert');
const cfg = require('../server/config');
const { scoreOf, saferFirst } = require('../server/score');

const blank = { startingTiles: 10, ownedTiles: 10, attacksMade: 0, attacksWon: 0, attacksReceived: 0, defencesHeld: 0, participants: 0 };

test('untouched country scores exactly the neutral baseline', () => {
  const { score, parts } = scoreOf(blank, 0, cfg.WEIGHTS);
  assert.deepStrictEqual(parts, { territory: 5000, defence: 5000, participation: 0, battle: 5000 });
  assert.strictEqual(score, Math.round((0.4 * 0.5 + 0.25 * 0.5 + 0.15 * 0.5) * 10000));
});

test('each factor moves the score in the right direction', () => {
  const s0 = scoreOf(blank, 5, cfg.WEIGHTS).score;
  assert.ok(scoreOf({ ...blank, ownedTiles: 12 }, 5, cfg.WEIGHTS).score > s0, 'more territory');
  assert.ok(scoreOf({ ...blank, attacksReceived: 4, defencesHeld: 4 }, 5, cfg.WEIGHTS).score > s0, 'successful defence');
  assert.ok(scoreOf({ ...blank, participants: 3 }, 5, cfg.WEIGHTS).score > s0, 'participation');
  assert.ok(scoreOf({ ...blank, attacksMade: 4, attacksWon: 4 }, 5, cfg.WEIGHTS).score > s0, 'battle performance');
  assert.ok(scoreOf({ ...blank, ownedTiles: 3 }, 5, cfg.WEIGHTS).score < s0, 'losing territory');
});

test('weights sum to 1', () => {
  const sum = Object.values(cfg.WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 1e-12);
});

test('tiebreaker is total and deterministic', () => {
  const mk = (code, o = {}) => ({ code, score: 100, ownedTiles: 10, participants: 1, defencesHeld: 0, ...o });
  const list = [mk('BR'), mk('AR'), mk('CA', { ownedTiles: 9 }), mk('DE', { participants: 0 }), mk('EG', { score: 99 })];
  const order = [...list].sort(saferFirst).map((s) => s.code);
  // safest first; last element is the one that would be eliminated
  assert.deepStrictEqual(order, ['BR', 'AR', 'DE', 'CA', 'EG']);
  const again = [...list].reverse().sort(saferFirst).map((s) => s.code);
  assert.deepStrictEqual(again, order);
});
