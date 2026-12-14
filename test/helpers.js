'use strict';
const base = require('../server/config');
const { open, getMeta } = require('../server/db-node');
const { seedWorld } = require('../server/countries');
const game = require('../server/game');

const T0 = Date.UTC(2027, 0, 1, 10, 0, 0); // 10:00 UTC on day 1

function world(overrides = {}) {
  const cfg = { ...base, ACTION_COOLDOWN_MS: 0, ...overrides };
  const db = open(':memory:');
  seedWorld(db, cfg, T0);
  const epoch = Number(getMeta(db, 'epoch'));
  return { cfg, db, epoch };
}

function player(w, name, code, now = T0) {
  return game.join(w.db, w.cfg, { name, countryCode: code }, now).token;
}

// Deterministic battle: set the target tile's defence so the attacker always wins or always loses.
function forceAttack(w, token, target, win, now) {
  const tileSql = target ? 'SELECT id FROM tiles WHERE owner_code = ? ORDER BY defence, id LIMIT 1' : 'SELECT id FROM tiles WHERE owner_code IS NULL ORDER BY defence, id LIMIT 1';
  const t = target ? w.db.prepare(tileSql).get(target) : w.db.prepare(tileSql).get();
  // ATTACK_STRENGTH/(ATTACK_STRENGTH+defence): ~1 with defence ~0, ~0 with huge defence
  w.db.prepare('UPDATE tiles SET defence = ? WHERE id = ?').run(win ? 1e-9 : 1e12, t.id);
  return game.attack(w.db, w.cfg, token, target, now);
}

module.exports = { T0, world, player, forceAttack };
