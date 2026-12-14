'use strict';
// Survival score and ranking. Every input comes from recorded game data
// (tiles, battles, actions). Nothing is estimated or invented here.

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

/**
 * Raw per-country stats for one cycle window [start, end).
 * Territory is the live tile ownership at the moment of the call.
 */
function cycleStats(db, start, end) {
  const countries = db.prepare(`
    SELECT c.code, c.name, c.numeric_id, c.status, c.eliminated_day, c.starting_tiles,
           (SELECT COUNT(*) FROM tiles t WHERE t.owner_code = c.code) AS owned_tiles
    FROM countries c`).all();

  const atk = db.prepare(`
    SELECT attacker_code AS code, COUNT(*) AS made, SUM(attacker_won) AS won
    FROM battles WHERE ts >= ? AND ts < ? GROUP BY attacker_code`).all(start, end);
  const def = db.prepare(`
    SELECT defender_code AS code, COUNT(*) AS received, SUM(1 - attacker_won) AS held
    FROM battles WHERE ts >= ? AND ts < ? AND defender_code IS NOT NULL GROUP BY defender_code`).all(start, end);
  const part = db.prepare(`
    SELECT country_code AS code, COUNT(DISTINCT player_id) AS players
    FROM actions WHERE ts >= ? AND ts < ? GROUP BY country_code`).all(start, end);

  const by = (rows) => Object.fromEntries(rows.map((r) => [r.code, r]));
  const A = by(atk), D = by(def), P = by(part);

  return countries.map((c) => ({
    code: c.code,
    name: c.name,
    numericId: c.numeric_id,
    status: c.status,
    eliminatedDay: c.eliminated_day,
    startingTiles: c.starting_tiles,
    ownedTiles: c.owned_tiles,
    attacksMade: A[c.code]?.made || 0,
    attacksWon: A[c.code]?.won || 0,
    attacksReceived: D[c.code]?.received || 0,
    defencesHeld: D[c.code]?.held || 0,
    participants: P[c.code]?.players || 0,
  }));
}

/**
 * Survival score in hundredths of a point (0..10000), so comparisons are exact integers.
 *  territory     = clamp(owned / starting, 0, 2) / 2       (holding your start = 0.5)
 *  defence       = (defences held + 1) / (attacks received + 2)
 *  participation = ln(1 + players) / ln(1 + most players of any surviving country)
 *  battle        = (attack wins + defences held + 1) / (battles fought + 2)
 */
function scoreOf(s, maxParticipants, W) {
  const territory = clamp(s.ownedTiles / s.startingTiles, 0, 2) / 2;
  const defence = (s.defencesHeld + 1) / (s.attacksReceived + 2);
  const participation = maxParticipants > 0 ? Math.log1p(s.participants) / Math.log1p(maxParticipants) : 0;
  const battle = (s.attacksWon + s.defencesHeld + 1) / (s.attacksMade + s.attacksReceived + 2);
  const total = W.territory * territory + W.defence * defence + W.participation * participation + W.battle * battle;
  return {
    score: Math.round(total * 10000),
    parts: {
      territory: Math.round(territory * 10000),
      defence: Math.round(defence * 10000),
      participation: Math.round(participation * 10000),
      battle: Math.round(battle * 10000),
    },
  };
}

/**
 * Predefined, deterministic tiebreaker. Returns < 0 when a is SAFER than b.
 * 1. higher survival score
 * 2. more tiles controlled
 * 3. more distinct participating players this cycle
 * 4. more successful defences this cycle
 * 5. ISO code, alphabetical: the code that sorts first is ranked lower (eliminated first)
 */
function saferFirst(a, b) {
  return (b.score - a.score)
    || (b.ownedTiles - a.ownedTiles)
    || (b.participants - a.participants)
    || (b.defencesHeld - a.defencesHeld)
    || (a.code < b.code ? 1 : a.code > b.code ? -1 : 0);
}

/** Ranked standings of surviving countries (rank 1 = safest) plus eliminated ones. */
function standings(db, start, end, cfg) {
  const stats = cycleStats(db, start, end);
  const alive = stats.filter((s) => s.status === 'alive');
  const maxP = alive.reduce((m, s) => Math.max(m, s.participants), 0);
  for (const s of stats) {
    const { score, parts } = scoreOf(s, maxP, cfg.WEIGHTS);
    s.score = score;
    s.parts = parts;
    s.territoryPct = Math.round((s.ownedTiles / s.startingTiles) * 1000) / 10;
  }
  alive.sort(saferFirst);
  const dangerCount = Math.min(cfg.DANGER_ZONE_SIZE, Math.max(0, alive.length - 1));
  alive.forEach((s, i) => {
    s.rank = i + 1;
    s.inDanger = i >= alive.length - dangerCount;
  });
  const eliminated = stats.filter((s) => s.status === 'eliminated')
    .sort((a, b) => b.eliminatedDay - a.eliminatedDay);
  return { alive, eliminated, maxParticipants: maxP };
}

module.exports = { cycleStats, scoreOf, saferFirst, standings };
