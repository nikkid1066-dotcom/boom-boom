'use strict';
const { tx, getMeta, setMeta } = require('./db');
const { clock } = require('./cycle');
const { standings } = require('./score');

function lastProcessedDay(db) {
  return db.prepare('SELECT COALESCE(MAX(day), 0) AS d FROM eliminations').get().d;
}

function aliveCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM countries WHERE status = 'alive'").get().n;
}

/**
 * Decide and record the result of one cycle. Runs inside BEGIN IMMEDIATE and
 * the eliminations.day PRIMARY KEY, so it can run any number of times, from any
 * number of processes, and still record exactly one result per day.
 * Returns the new record, or null if the day was already decided.
 */
function processDay(db, cfg, day, now) {
  return tx(db, () => {
    if (db.prepare('SELECT 1 FROM eliminations WHERE day = ?').get(day)) return null;
    if (aliveCount(db) <= 1) return null;
    const c = clock(db, cfg);
    const start = c.start(day), end = c.end(day);
    if (now < end) throw new Error(`Day ${day} has not ended yet`);

    const st = standings(db, start, end, cfg);
    const actions = db.prepare('SELECT COUNT(*) AS n FROM actions WHERE ts >= ? AND ts < ?').get(start, end).n;
    const compact = st.alive.map((s) => ({
      code: s.code, rank: s.rank, score: s.score, ownedTiles: s.ownedTiles, participants: s.participants,
      attacksMade: s.attacksMade, attacksWon: s.attacksWon, attacksReceived: s.attacksReceived, defencesHeld: s.defencesHeld,
    }));
    const insert = db.prepare(`INSERT INTO eliminations
      (day, outcome, country_code, cycle_start, cycle_end, processed_at, final_score, final_rank,
       countries_in_cycle, territory_pct, defenders_total, top_attackers, stats)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    // No recorded player action at all in the cycle (for example the server was offline):
    // there is no real data to judge by, so nobody is eliminated for that day.
    if (actions === 0) {
      insert.run(day, 'no_contest', null, start, end, now, null, null, st.alive.length, null, null, null,
        JSON.stringify({ reason: 'No player actions were recorded during this cycle.', standings: compact }));
      return getRecord(db, day);
    }

    const loser = st.alive[st.alive.length - 1];
    const topAttackers = db.prepare(`
      SELECT b.attacker_code AS code, c.name AS name, COUNT(*) AS wins
      FROM battles b JOIN countries c ON c.code = b.attacker_code
      WHERE b.defender_code = ? AND b.attacker_won = 1
      GROUP BY b.attacker_code ORDER BY wins DESC, b.attacker_code ASC LIMIT 3`).all(loser.code);
    const defenders = db.prepare(`
      SELECT COUNT(DISTINCT player_id) AS n FROM actions
      WHERE kind = 'reinforce' AND target_code = ?`).get(loser.code).n;

    db.prepare("UPDATE countries SET status = 'eliminated', eliminated_day = ? WHERE code = ? AND status = 'alive'")
      .run(day, loser.code);
    // Its territory becomes neutral and can be captured by surviving countries.
    db.prepare('UPDATE tiles SET owner_code = NULL, defence = ? WHERE owner_code = ?')
      .run(cfg.NEUTRAL_TILE_DEFENCE, loser.code);

    insert.run(day, 'eliminated', loser.code, start, end, now, loser.score, loser.rank, st.alive.length,
      loser.territoryPct, defenders, JSON.stringify(topAttackers),
      JSON.stringify({ loser: { ...loser }, standings: compact }));

    if (aliveCount(db) === 1) {
      const champ = db.prepare("SELECT code FROM countries WHERE status = 'alive'").get();
      setMeta(db, 'champion', champ.code);
      setMeta(db, 'champion_day', day);
    }
    return getRecord(db, day);
  });
}

/** Process every cycle that has ended and not been decided yet, oldest first. */
function processDue(db, cfg, now) {
  const c = clock(db, cfg);
  const done = [];
  for (;;) {
    const day = lastProcessedDay(db) + 1;
    if (c.end(day) > now || aliveCount(db) <= 1) break;
    const rec = processDay(db, cfg, day, now);
    if (rec) done.push(rec);
    else if (lastProcessedDay(db) < day) break; // nothing written and nothing to do
  }
  return done;
}

function getRecord(db, day) {
  const r = db.prepare(`SELECT e.*, c.name AS country_name FROM eliminations e
    LEFT JOIN countries c ON c.code = e.country_code WHERE e.day = ?`).get(day);
  return r ? formatRecord(r) : null;
}

function formatRecord(r) {
  return {
    day: r.day,
    outcome: r.outcome,
    code: r.country_code,
    name: r.country_name,
    cycleStart: r.cycle_start,
    cycleEnd: r.cycle_end,
    processedAt: r.processed_at,
    finalScore: r.final_score == null ? null : r.final_score / 100,
    finalRank: r.final_rank,
    countriesInCycle: r.countries_in_cycle,
    territoryPct: r.territory_pct,
    defendersTotal: r.defenders_total,
    topAttackers: r.top_attackers ? JSON.parse(r.top_attackers) : [],
    stats: JSON.parse(r.stats),
  };
}

function history(db) {
  return db.prepare(`SELECT e.*, c.name AS country_name FROM eliminations e
    LEFT JOIN countries c ON c.code = e.country_code ORDER BY e.day DESC`).all()
    .map((r) => { const f = formatRecord(r); delete f.stats.standings; return f; });
}

module.exports = { processDay, processDue, lastProcessedDay, getRecord, history };
