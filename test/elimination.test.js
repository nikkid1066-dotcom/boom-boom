'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { T0, world, player, forceAttack } = require('./helpers');
const { processDay, processDue, history } = require('../server/elimination');
const { standings } = require('../server/score');
const { clock } = require('../server/cycle');
const game = require('../server/game');

const H = 3600 * 1000;

test('day 1 ends at the next 00:00 UTC', () => {
  const w = world();
  const c = clock(w.db, w.cfg);
  assert.strictEqual(new Date(c.end(1)).toISOString(), '2027-01-02T00:00:00.000Z');
  assert.strictEqual(c.dayAt(c.end(1) - 1), 1);
  assert.strictEqual(c.dayAt(c.end(1)), 2);
});

test('the lowest survival score is eliminated, exactly once', () => {
  const w = world();
  const fr = player(w, 'fr', 'FR');
  player(w, 'de', 'DE');
  // France takes 3 tiles from Germany: Germany is now clearly last.
  for (let i = 0; i < 3; i++) forceAttack(w, fr, 'DE', true, T0 + i);
  const c = clock(w.db, w.cfg);
  const st = standings(w.db, c.start(1), c.end(1), w.cfg);
  assert.strictEqual(st.alive.at(-1).code, 'DE');
  assert.ok(st.alive.at(-1).inDanger);

  assert.throws(() => processDay(w.db, w.cfg, 1, c.end(1) - 1), /not ended/);
  const rec = processDay(w.db, w.cfg, 1, c.end(1));
  assert.strictEqual(rec.outcome, 'eliminated');
  assert.strictEqual(rec.code, 'DE');
  assert.strictEqual(rec.finalRank, 173);
  assert.strictEqual(rec.territoryPct, 70);
  assert.deepStrictEqual(rec.topAttackers.map((a) => [a.code, a.wins]), [['FR', 3]]);

  // second run for the same day does nothing
  assert.strictEqual(processDay(w.db, w.cfg, 1, c.end(1) + 5), null);
  assert.deepStrictEqual(processDue(w.db, w.cfg, c.end(1) + 10), []);
  assert.strictEqual(w.db.prepare("SELECT COUNT(*) n FROM countries WHERE status='eliminated'").get().n, 1);
  assert.strictEqual(history(w.db).length, 1);
});

test('eliminated territory turns neutral; eliminated countries cannot attack or be attacked', () => {
  const w = world();
  const fr = player(w, 'fr', 'FR');
  const de = player(w, 'de', 'DE');
  forceAttack(w, fr, 'DE', true, T0);
  const end = clock(w.db, w.cfg).end(1);
  processDue(w.db, w.cfg, end);
  assert.strictEqual(w.db.prepare("SELECT COUNT(*) n FROM tiles WHERE owner_code='DE'").get().n, 0);
  assert.strictEqual(w.db.prepare('SELECT COUNT(*) n FROM tiles WHERE owner_code IS NULL').get().n, 9);

  assert.throws(() => game.attack(w.db, w.cfg, de, 'FR', end + 1000), /eliminated/);
  assert.throws(() => game.attack(w.db, w.cfg, fr, 'DE', end + 2000), /eliminated and cannot be attacked/);
  const r = forceAttack(w, fr, null, true, end + 3000);
  assert.strictEqual(r.tileHome, 'DE');
  assert.strictEqual(r.target, null);
  // An eliminated country's player can join a surviving country
  const j = game.join(w.db, w.cfg, { name: 'de', countryCode: 'IT', token: de }, end + 4000);
  assert.strictEqual(j.player.countryCode, 'IT');
  // A surviving country's player cannot switch sides
  assert.throws(() => game.join(w.db, w.cfg, { name: 'fr', countryCode: 'IT', token: fr }, end + 5000), /until it is eliminated/);
});

test('a cycle with no recorded player actions eliminates nobody', () => {
  const w = world();
  const end = clock(w.db, w.cfg).end(1);
  const [rec] = processDue(w.db, w.cfg, end);
  assert.strictEqual(rec.outcome, 'no_contest');
  assert.strictEqual(w.db.prepare("SELECT COUNT(*) n FROM countries WHERE status='eliminated'").get().n, 0);
});

test('catching up after downtime decides each missed day once, in order', () => {
  const w = world();
  const fr = player(w, 'fr', 'FR');
  forceAttack(w, fr, 'DE', true, T0);
  const c = clock(w.db, w.cfg);
  const recs = processDue(w.db, w.cfg, c.end(3) + H);
  assert.deepStrictEqual(recs.map((r) => [r.day, r.outcome]), [[1, 'eliminated'], [2, 'no_contest'], [3, 'no_contest']]);
});

test('actions after the deadline wait for the elimination to be decided first', () => {
  const w = world();
  const fr = player(w, 'fr', 'FR');
  player(w, 'de', 'DE');
  forceAttack(w, fr, 'DE', true, T0);
  const end = clock(w.db, w.cfg).end(1);
  // game.attack settles due cycles itself before acting, so DE is gone before the attack resolves
  assert.throws(() => game.attack(w.db, w.cfg, fr, 'DE', end + 1), /eliminated/);
  assert.strictEqual(history(w.db)[0].code, 'DE');
});

test('battles are only counted in the cycle they happened in', () => {
  const w = world();
  const fr = player(w, 'fr', 'FR');
  player(w, 'de', 'DE');
  const c = clock(w.db, w.cfg);
  forceAttack(w, fr, 'DE', false, c.end(1) - 1);
  processDue(w.db, w.cfg, c.end(1));
  const st2 = standings(w.db, c.start(2), c.end(2), w.cfg);
  const frRow = st2.alive.find((s) => s.code === 'FR');
  assert.strictEqual(frRow.attacksMade, 0);
});

test('cooldown limits how fast one player can act', () => {
  const w = world({ ACTION_COOLDOWN_MS: 2000 });
  const fr = player(w, 'fr', 'FR');
  game.reinforce(w.db, w.cfg, fr, T0);
  assert.throws(() => game.reinforce(w.db, w.cfg, fr, T0 + 500), /Cooldown/);
  game.reinforce(w.db, w.cfg, fr, T0 + 2000);
});

test('last country standing is crowned and eliminations stop', () => {
  const w = world();
  // leave only three countries alive
  w.db.prepare("UPDATE countries SET status='eliminated', eliminated_day=0 WHERE code NOT IN ('FR','DE','IT')").run();
  const fr = player(w, 'fr', 'FR');
  const c = clock(w.db, w.cfg);
  forceAttack(w, fr, 'DE', true, T0);
  processDue(w.db, w.cfg, c.end(1));
  forceAttack(w, fr, 'IT', true, c.end(1) + H);
  const recs = processDue(w.db, w.cfg, c.end(5));
  assert.deepStrictEqual(recs.map((r) => r.code), ['IT']);
  assert.strictEqual(require('../server/db-node').getMeta(w.db, 'champion'), 'FR');
  assert.throws(() => game.reinforce(w.db, w.cfg, fr, c.end(5)), /game is over/);
});
