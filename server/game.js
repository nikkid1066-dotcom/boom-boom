'use strict';
const crypto = require('node:crypto');
const { tx } = require('./db');
const { clock } = require('./cycle');
const { processDue, lastProcessedDay } = require('./elimination');

class GameError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const roll = () => crypto.randomInt(0, 1_000_000) / 1_000_000;

function country(db, code) {
  return db.prepare('SELECT * FROM countries WHERE code = ?').get(code);
}

function playerByToken(db, token) {
  if (!token) return null;
  return db.prepare('SELECT * FROM players WHERE token_hash = ?').get(hash(token)) || null;
}

// Before any action: settle every finished cycle, and refuse to act if a
// finished cycle is still undecided (another process is deciding it right now).
function guardCycle(db, cfg, now) {
  processDue(db, cfg, now);
}
function assertCycleSettled(db, cfg, now) {
  const c = clock(db, cfg);
  const champion = db.prepare("SELECT COUNT(*) AS n FROM countries WHERE status='alive'").get().n <= 1;
  if (champion) throw new GameError(409, 'The game is over: only one country remains.');
  if (lastProcessedDay(db) < c.dayAt(now) - 1) throw new GameError(503, 'Elimination in progress. Try again in a moment.');
}

function join(db, cfg, { name, countryCode, token }, now) {
  name = String(name || '').trim().slice(0, 24);
  if (!name) throw new GameError(400, 'Pick a player name.');
  const c = country(db, String(countryCode || '').toUpperCase());
  if (!c) throw new GameError(400, 'Unknown country.');
  if (c.status !== 'alive') throw new GameError(409, `${c.name} has been eliminated. Join a surviving country.`);

  const existing = playerByToken(db, token);
  if (existing) {
    const mine = country(db, existing.country_code);
    if (mine.status === 'alive' && mine.code !== c.code) {
      throw new GameError(409, `You fight for ${mine.name} until it is eliminated.`);
    }
    db.prepare('UPDATE players SET country_code = ?, name = ? WHERE id = ?').run(c.code, name, existing.id);
    return { token, player: publicPlayer(db, existing.id) };
  }
  const newToken = crypto.randomBytes(32).toString('base64url');
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO players (id, token_hash, name, country_code, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, hash(newToken), name, c.code, now);
  return { token: newToken, player: publicPlayer(db, id) };
}

function publicPlayer(db, id) {
  const p = db.prepare(`SELECT p.id, p.name, p.country_code AS countryCode, c.name AS countryName, c.status AS countryStatus
    FROM players p JOIN countries c ON c.code = p.country_code WHERE p.id = ?`).get(id);
  return p ? { ...p } : null;
}

function actingPlayer(db, cfg, token, now) {
  const p = playerByToken(db, token);
  if (!p) throw new GameError(401, 'Join a country first.');
  const mine = country(db, p.country_code);
  if (mine.status !== 'alive') throw new GameError(409, `${mine.name} has been eliminated and can no longer fight. Join a surviving country.`);
  const wait = p.last_action_at + cfg.ACTION_COOLDOWN_MS - now;
  if (wait > 0) throw new GameError(429, `Cooldown: ${Math.ceil(wait / 1000)}s`);
  return { p, mine };
}

/** Attack a surviving country, or a neutral tile when targetCode is null/'NEUTRAL'. */
function attack(db, cfg, token, targetCode, now) {
  guardCycle(db, cfg, now);
  return tx(db, () => {
    assertCycleSettled(db, cfg, now);
    const { p, mine } = actingPlayer(db, cfg, token, now);
    const neutral = !targetCode || String(targetCode).toUpperCase() === 'NEUTRAL';
    let tile, target = null;
    if (neutral) {
      tile = db.prepare('SELECT * FROM tiles WHERE owner_code IS NULL ORDER BY defence ASC, id ASC LIMIT 1').get();
      if (!tile) throw new GameError(409, 'There is no neutral territory to capture.');
    } else {
      target = country(db, String(targetCode).toUpperCase());
      if (!target) throw new GameError(400, 'Unknown country.');
      if (target.code === mine.code) throw new GameError(400, 'You cannot attack your own country.');
      if (target.status !== 'alive') throw new GameError(409, `${target.name} has been eliminated and cannot be attacked. Capture its neutral territory instead.`);
      tile = db.prepare('SELECT * FROM tiles WHERE owner_code = ? ORDER BY defence ASC, id ASC LIMIT 1').get(target.code);
      if (!tile) throw new GameError(409, `${target.name} holds no territory right now.`);
    }
    const pWin = cfg.ATTACK_STRENGTH / (cfg.ATTACK_STRENGTH + tile.defence);
    const won = roll() < pWin;
    if (won) {
      db.prepare('UPDATE tiles SET owner_code = ?, defence = ? WHERE id = ?').run(mine.code, cfg.BASE_TILE_DEFENCE, tile.id);
    } else {
      db.prepare('UPDATE tiles SET defence = ? WHERE id = ?').run(Math.max(cfg.MIN_TILE_DEFENCE, tile.defence - cfg.FAILED_ATTACK_WEAR), tile.id);
    }
    const defender = neutral ? null : target.code;
    db.prepare('INSERT INTO battles (ts, player_id, attacker_code, defender_code, tile_id, attacker_won) VALUES (?, ?, ?, ?, ?, ?)')
      .run(now, p.id, mine.code, defender, tile.id, won ? 1 : 0);
    db.prepare("INSERT INTO actions (ts, player_id, country_code, kind, target_code) VALUES (?, ?, ?, 'attack', ?)")
      .run(now, p.id, mine.code, defender);
    db.prepare('UPDATE players SET last_action_at = ? WHERE id = ?').run(now, p.id);
    return { won, chance: Math.round(pWin * 100), tileId: tile.id, target: defender, tileHome: tile.home_code };
  });
}

/** Strengthen your country's weakest tile. Counts as a defence action. */
function reinforce(db, cfg, token, now) {
  guardCycle(db, cfg, now);
  return tx(db, () => {
    assertCycleSettled(db, cfg, now);
    const { p, mine } = actingPlayer(db, cfg, token, now);
    const tile = db.prepare('SELECT * FROM tiles WHERE owner_code = ? AND defence < ? ORDER BY defence ASC, id ASC LIMIT 1')
      .get(mine.code, cfg.MAX_TILE_DEFENCE);
    if (!tile) {
      const any = db.prepare('SELECT 1 FROM tiles WHERE owner_code = ?').get(mine.code);
      throw new GameError(409, any ? 'All your tiles are at maximum defence. Go on the attack!' : `${mine.name} holds no territory. Capture some first.`);
    }
    const defence = Math.min(cfg.MAX_TILE_DEFENCE, tile.defence + cfg.REINFORCE_AMOUNT);
    db.prepare('UPDATE tiles SET defence = ? WHERE id = ?').run(defence, tile.id);
    db.prepare("INSERT INTO actions (ts, player_id, country_code, kind, target_code) VALUES (?, ?, ?, 'reinforce', ?)")
      .run(now, p.id, mine.code, mine.code);
    db.prepare('UPDATE players SET last_action_at = ? WHERE id = ?').run(now, p.id);
    return { tileId: tile.id, defence };
  });
}

module.exports = { GameError, join, attack, reinforce, playerByToken, publicPlayer };
