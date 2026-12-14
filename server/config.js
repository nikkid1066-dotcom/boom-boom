'use strict';
// All timing is server-side and in UTC. The client only ever displays what the server says.
const DAY_MS = 24 * 60 * 60 * 1000;

function intEnv(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

// `npm run dev` passes --dev: 5-minute cycles so you can watch eliminations happen.
const DEV = process.argv.includes('--dev');
const CYCLE_MS = intEnv('CYCLE_MS', DEV ? 5 * 60 * 1000 : DAY_MS);
if (process.env.NODE_ENV === 'production' && CYCLE_MS !== DAY_MS) {
  throw new Error('CYCLE_MS can only be changed outside production. Production eliminations run every 24h at 00:00 UTC.');
}
if (DAY_MS % CYCLE_MS !== 0 && CYCLE_MS !== DAY_MS) {
  throw new Error('CYCLE_MS must divide 24h evenly so cycles stay aligned to 00:00 UTC');
}

module.exports = {
  DAY_MS,
  CYCLE_MS,
  PORT: intEnv('PORT', 3000),
  DB_PATH: process.env.DB_PATH || 'data/game.db',

  // Every country starts with the same number of tiles, whatever its real-world size.
  TILES_PER_COUNTRY: 10,
  // Countries in the bottom N of the survival ranking are flagged "in danger".
  DANGER_ZONE_SIZE: 5,

  // Combat
  ATTACK_STRENGTH: 10,
  BASE_TILE_DEFENCE: 10,
  NEUTRAL_TILE_DEFENCE: 8,
  REINFORCE_AMOUNT: 5,
  MAX_TILE_DEFENCE: 60,
  FAILED_ATTACK_WEAR: 3,
  MIN_TILE_DEFENCE: 5,
  ACTION_COOLDOWN_MS: intEnv('ACTION_COOLDOWN_MS', 2000),
  JOIN_LIMIT_PER_MIN: intEnv('JOIN_LIMIT_PER_MIN', DEV ? 1000 : 10),
  // "Active" attackers/defenders = distinct players who acted in this window.
  ACTIVE_WINDOW_MS: 15 * 60 * 1000,

  // Survival score weights (sum to 1). See docs/ELIMINATION.md.
  WEIGHTS: { territory: 0.40, defence: 0.25, participation: 0.20, battle: 0.15 },

  // Elimination probability model. See docs/ELIMINATION.md.
  PROB_SAMPLES: 4000,
  PROB_DEFAULT_SIGMA_24H: 8,
  PROB_MIN_SIGMA_24H: 2,
  PROB_MAX_SIGMA_24H: 30,
  SNAPSHOT_EVERY_MS: 5 * 60 * 1000,
};
