'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const cfg = require('./config');
const { open } = require('./db');
const { seedWorld } = require('./countries');
const { processDue } = require('./elimination');
const { clock } = require('./cycle');
const { createState } = require('./state');
const game = require('./game');

function createServer({ db, now = () => Date.now(), log = console.log } = {}) {
  db = db || open(cfg.DB_PATH);
  seedWorld(db, cfg, now());
  const state = createState(db, cfg);
  const clients = new Set();

  function send(res, event, data) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  function broadcast(event, data) {
    for (const res of clients) send(res, event, data);
  }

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

  // ---- server-side UTC scheduler ----
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    const t = now();
    const next = clock(db, cfg).end(clock(db, cfg).dayAt(t));
    timer = setTimeout(() => { settle(); schedule(); }, Math.min(next - t + 25, 2 ** 31 - 1));
  }
  const safety = setInterval(settle, 15000);          // catches sleep/clock drift
  const ticker = setInterval(() => { if (clients.size) broadcast('state', state.summary(now())); }, 2000);
  const snapper = setInterval(() => state.snapshot(now()), cfg.SNAPSHOT_EVERY_MS);

  // ---- HTTP ----
  const root = path.join(__dirname, '..');
  const STATIC = {
    '/vendor/globe.gl.min.js': 'node_modules/globe.gl/dist/globe.gl.min.js',
    '/vendor/topojson-client.min.js': 'node_modules/topojson-client/dist/topojson-client.min.js',
    '/data/countries-110m.json': 'node_modules/world-atlas/countries-110m.json',
  };
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

  function serveFile(res, file) {
    fs.readFile(file, (err, buf) => {
      if (err) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
      res.end(buf);
    });
  }
  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (c) => { data += c; if (data.length > 10_000) { reject(new game.GameError(413, 'Too large')); req.destroy(); } });
      req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new game.GameError(400, 'Bad JSON')); } });
    });
  }
  const token = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;

  const joinHits = new Map();
  function limitJoin(req) {
    const ip = req.socket.remoteAddress || '?';
    const t = now();
    const hits = (joinHits.get(ip) || []).filter((x) => t - x < 60000);
    if (hits.length >= cfg.JOIN_LIMIT_PER_MIN) throw new game.GameError(429, 'Too many sign-ups from this address. Try again in a minute.');
    hits.push(t); joinHits.set(ip, hits);
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/state') { settle(); return json(res, 200, state.summary(now())); }
    if (req.method === 'GET' && p === '/api/history') { settle(); return json(res, 200, { history: state.history() }); }
    if (req.method === 'GET' && p.startsWith('/api/country/')) {
      settle();
      const d = state.countryDetail(p.slice(13).toUpperCase(), now());
      return d ? json(res, 200, d) : json(res, 404, { error: 'Unknown country' });
    }
    if (req.method === 'GET' && p === '/api/me') {
      const pl = game.playerByToken(db, token(req));
      return json(res, 200, { player: pl ? game.publicPlayer(db, pl.id) : null, cooldownMs: cfg.ACTION_COOLDOWN_MS });
    }
    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      clients.add(res);
      send(res, 'state', state.summary(now()));
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'POST' && p === '/api/join') {
      limitJoin(req);
      const b = await readBody(req);
      settle();
      return json(res, 200, game.join(db, cfg, { name: b.name, countryCode: b.country, token: token(req) }, now()));
    }
    if (req.method === 'POST' && p === '/api/attack') {
      const b = await readBody(req);
      settle();
      const r = game.attack(db, cfg, token(req), b.target, now());
      state.invalidate();
      broadcast('battle', { attacker: game.playerByToken(db, token(req)).country_code, ...r });
      return json(res, 200, r);
    }
    if (req.method === 'POST' && p === '/api/reinforce') {
      settle();
      const r = game.reinforce(db, cfg, token(req), now());
      return json(res, 200, r);
    }
    if (req.method === 'GET') {
      if (STATIC[p]) return serveFile(res, path.join(root, STATIC[p]));
      const flag = p.match(/^\/flags\/([a-z]{2})\.svg$/);
      if (flag) return serveFile(res, path.join(root, 'node_modules/flag-icons/flags/4x3', `${flag[1]}.svg`));
      const rel = p === '/' ? 'index.html' : p.slice(1);
      if (/^[\w.-]+$/.test(rel)) return serveFile(res, path.join(root, 'public', rel));
    }
    json(res, 404, { error: 'Not found' });
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      if (err instanceof game.GameError) return json(res, err.status, { error: err.message });
      log(err);
      json(res, 500, { error: 'Server error' });
    });
  });

  settle();
  schedule();
  state.snapshot(now());
  server.on('close', () => { clearTimeout(timer); clearInterval(safety); clearInterval(ticker); clearInterval(snapper); });
  return { server, db, settle, state };
}

if (require.main === module) {
  const { server } = createServer();
  server.listen(cfg.PORT, () => {
    console.log(`Capture the World running on http://localhost:${cfg.PORT}`);
    if (cfg.CYCLE_MS !== cfg.DAY_MS) console.log(`DEV MODE: cycles last ${cfg.CYCLE_MS / 60000} minutes instead of 24h`);
  });
}

module.exports = { createServer };
