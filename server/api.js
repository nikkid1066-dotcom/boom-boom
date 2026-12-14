'use strict';
// Game API shared by the Node server and the Cloudflare Durable Object.
const { seedWorld } = require('./countries');
const { processDue } = require('./elimination');
const { clock } = require('./cycle');
const { createState } = require('./state');
const game = require('./game');

function createApi({ db, cfg, now, broadcast, log = console.log }) {
  seedWorld(db, cfg, now());
  const state = createState(db, cfg);

  // Settle every finished cycle and announce anything new. Safe to call any time, any number of times.
  function settle() {
    const records = processDue(db, cfg, now());
    for (const r of records) {
      state.invalidate();
      log(`[elimination] day ${r.day}: ${r.outcome}${r.code ? ` ${r.name} (${r.code}) score ${r.finalScore}` : ''}`);
      broadcast('elimination', r);
    }
    return records;
  }

  function nextDeadline() {
    const c = clock(db, cfg);
    return c.end(c.dayAt(now()));
  }

  const joinHits = new Map();
  function limitJoin(ip) {
    const t = now();
    const hits = (joinHits.get(ip) || []).filter((x) => t - x < 60000);
    if (hits.length >= cfg.JOIN_LIMIT_PER_MIN) throw new game.GameError(429, 'Too many sign-ups from this address. Try again in a minute.');
    hits.push(t); joinHits.set(ip, hits);
    if (joinHits.size > 10000) joinHits.clear();
  }

  /** Returns { status, body } or null when the path is not an API route. */
  async function handle({ method, path, token, ip, readBody }) {
    try {
      if (method === 'GET' && path === '/api/state') { settle(); return ok(state.summary(now())); }
      if (method === 'GET' && path === '/api/history') { settle(); return ok({ history: state.history() }); }
      if (method === 'GET' && path.startsWith('/api/country/')) {
        settle();
        const d = state.countryDetail(path.slice(13).toUpperCase(), now());
        return d ? ok(d) : { status: 404, body: { error: 'Unknown country' } };
      }
      if (method === 'GET' && path === '/api/me') {
        const pl = game.playerByToken(db, token);
        return ok({ player: pl ? game.publicPlayer(db, pl.id) : null, cooldownMs: cfg.ACTION_COOLDOWN_MS });
      }
      if (method === 'POST' && path === '/api/join') {
        limitJoin(ip || '?');
        const b = await readBody();
        settle();
        return ok(game.join(db, cfg, { name: b.name, countryCode: b.country, token }, now()));
      }
      if (method === 'POST' && path === '/api/attack') {
        const b = await readBody();
        settle();
        const r = game.attack(db, cfg, token, b.target, now());
        state.invalidate();
        broadcast('battle', { attacker: game.playerByToken(db, token).country_code, ...r });
        return ok(r);
      }
      if (method === 'POST' && path === '/api/reinforce') {
        settle();
        return ok(game.reinforce(db, cfg, token, now()));
      }
      return null;
    } catch (err) {
      if (err instanceof game.GameError) return { status: err.status, body: { error: err.message } };
      log(err);
      return { status: 500, body: { error: 'Server error' } };
    }
  }
  const ok = (body) => ({ status: 200, body });

  return { handle, settle, state, nextDeadline };
}

module.exports = { createApi };
