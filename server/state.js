'use strict';
const { clock } = require('./cycle');
const { standings } = require('./score');
const { history } = require('./elimination');
const { measureSigma24, eliminationOdds } = require('./probability');
const { getMeta } = require('./db');

function createState(db, cfg) {
  let oddsCache = { at: 0, day: 0, odds: {}, model: null };

  function current(now) {
    const clk = clock(db, cfg);
    const day = clk.dayAt(now);
    const start = clk.start(day), end = clk.end(day);
    const st = standings(db, start, end, cfg);
    const champion = getMeta(db, 'champion');

    if (now - oddsCache.at > 15000 || oddsCache.day !== day || oddsCache.n !== st.alive.length) {
      const vol = measureSigma24(db, cfg, clk, now);
      oddsCache = {
        at: now, day, n: st.alive.length,
        odds: champion ? {} : eliminationOdds(st.alive, vol.sigma24, end - now, cfg),
        model: { ...vol, label: 'Estimate from a statistical model, not a guaranteed prediction.' },
      };
    }
    for (const s of st.alive) s.eliminationChance = oddsCache.odds[s.code] ?? null;
    return { clk, day, start, end, st, champion, model: oddsCache.model };
  }

  function summary(now) {
    const { day, start, end, st, champion, model } = current(now);
    const compact = (s) => ({
      code: s.code, name: s.name, numericId: s.numericId, status: s.status, rank: s.rank ?? null,
      score: s.score / 100, territoryPct: s.territoryPct, ownedTiles: s.ownedTiles, inDanger: !!s.inDanger,
      eliminatedDay: s.eliminatedDay ?? null, eliminationChance: s.eliminationChance ?? null,
    });
    return {
      serverNow: now,
      day,
      cycleStart: start,
      nextEliminationAt: champion ? null : end,
      champion: champion && st.alive[0] ? compact(st.alive[0]) : null,
      totals: {
        remaining: st.alive.length,
        eliminated: st.eliminated.length,
        inDanger: st.alive.filter((s) => s.inDanger).length,
      },
      leading: st.alive[0] ? compact(st.alive[0]) : null,
      neutralTiles: db.prepare('SELECT COUNT(*) AS n FROM tiles WHERE owner_code IS NULL').get().n,
      battlesThisCycle: db.prepare('SELECT COUNT(*) AS n FROM battles WHERE ts >= ? AND ts < ?').get(start, end).n,
      standings: st.alive.map(compact),
      eliminated: st.eliminated.map(compact),
      probabilityModel: model,
    };
  }

  function countryDetail(code, now) {
    const { day, start, end, st, champion } = current(now);
    const s = st.alive.find((x) => x.code === code) || st.eliminated.find((x) => x.code === code);
    if (!s) return null;
    const since = now - cfg.ACTIVE_WINDOW_MS;
    const activeAttackers = db.prepare(`SELECT COUNT(DISTINCT player_id) AS n FROM actions
      WHERE kind='attack' AND target_code = ? AND ts >= ?`).get(code, since).n;
    const activeDefenders = db.prepare(`SELECT COUNT(DISTINCT player_id) AS n FROM actions
      WHERE kind='reinforce' AND target_code = ? AND ts >= ?`).get(code, since).n;
    const attackingIt = db.prepare(`SELECT b.attacker_code AS code, c.name, COUNT(*) AS attacks, SUM(b.attacker_won) AS wins
      FROM battles b JOIN countries c ON c.code = b.attacker_code
      WHERE b.defender_code = ? AND b.ts >= ? AND b.ts < ?
      GROUP BY b.attacker_code ORDER BY attacks DESC, wins DESC, b.attacker_code LIMIT 3`).all(code, start, end);
    const itAttacks = db.prepare(`SELECT b.defender_code AS code, c.name, COUNT(*) AS attacks, SUM(b.attacker_won) AS wins
      FROM battles b JOIN countries c ON c.code = b.defender_code
      WHERE b.attacker_code = ? AND b.ts >= ? AND b.ts < ?
      GROUP BY b.defender_code ORDER BY attacks DESC, wins DESC, b.defender_code LIMIT 3`).all(code, start, end);
    const players = db.prepare('SELECT COUNT(*) AS n FROM players WHERE country_code = ?').get(code).n;
    const tiles = db.prepare('SELECT id, home_code AS home, defence FROM tiles WHERE owner_code = ? ORDER BY id').all(code);
    const statusLabel = s.status === 'eliminated' ? 'Eliminated'
      : (champion ? 'Champion' : (s.inDanger ? 'In danger' : 'Safe'));
    return {
      code: s.code, name: s.name, status: s.status, statusLabel, day,
      rank: s.rank ?? null, ranked: st.alive.length,
      eliminatedDay: s.eliminatedDay ?? null,
      timeRemainingMs: s.status === 'alive' && !champion ? end - now : null,
      score: s.score / 100,
      scoreParts: Object.fromEntries(Object.entries(s.parts).map(([k, v]) => [k, v / 100])),
      territoryPct: s.territoryPct, ownedTiles: s.ownedTiles, startingTiles: s.startingTiles, tiles,
      cycle: {
        attacksMade: s.attacksMade, attacksWon: s.attacksWon,
        attacksReceived: s.attacksReceived, defencesHeld: s.defencesHeld, participants: s.participants,
      },
      registeredPlayers: players,
      activeAttackers, activeDefenders,
      topAttackingIt: attackingIt, topItAttacks: itAttacks,
      eliminationChance: s.eliminationChance ?? null,
    };
  }

  function snapshot(now) {
    const { st } = current(now);
    const ins = db.prepare('INSERT OR IGNORE INTO score_snapshots (ts, code, score) VALUES (?, ?, ?)');
    for (const s of st.alive) ins.run(now, s.code, s.score);
    db.prepare('DELETE FROM score_snapshots WHERE ts < ?').run(now - 3 * cfg.DAY_MS);
  }

  return { summary, countryDetail, snapshot, history: () => history(db), invalidate: () => { oddsCache.at = 0; } };
}

module.exports = { createState };
