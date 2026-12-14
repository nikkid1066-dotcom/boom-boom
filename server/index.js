'use strict';
// Node.js server: `npm start` / `npm run dev`. On Cloudflare the same game runs from cloudflare/worker.js.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const cfg = require('./config');
const { open } = require('./db-node');
const { createApi } = require('./api');

function createServer({ db, now = () => Date.now(), log = console.log } = {}) {
  db = db || open(cfg.DB_PATH);
  const clients = new Set();
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => { for (const res of clients) send(res, event, data); };
  const api = createApi({ db, cfg, now, broadcast, log });

  // ---- server-side UTC scheduler ----
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { api.settle(); schedule(); }, Math.min(api.nextDeadline() - now() + 25, 2 ** 31 - 1));
  }
  const safety = setInterval(api.settle, 15000); // catches sleep/clock drift
  const ticker = setInterval(() => { if (clients.size) broadcast('state', api.state.summary(now())); }, 2000);
  const snapper = setInterval(() => api.state.snapshot(now()), cfg.SNAPSHOT_EVERY_MS);

  // ---- HTTP ----
  const root = path.join(__dirname, '..');
  const { STATIC } = require('../scripts/assets');
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  function serveFile(res, file) {
    fs.readFile(file, (err, buf) => {
      if (err) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
      res.end(buf);
    });
  }
  function readBody(req) {
    return () => new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (c) => { data += c; if (data.length > 10_000) { reject(new Error('Too large')); req.destroy(); } });
      req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
    });
  }

  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      clients.add(res);
      send(res, 'state', api.state.summary(now()));
      req.on('close', () => clients.delete(res));
      return;
    }
    if (p.startsWith('/api/')) {
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;
      const r = await api.handle({ method: req.method, path: p, token, ip: req.socket.remoteAddress, readBody: readBody(req) });
      return r ? json(res, r.status, r.body) : json(res, 404, { error: 'Not found' });
    }
    if (req.method === 'GET') {
      if (STATIC[p]) return serveFile(res, path.join(root, STATIC[p]));
      const flag = p.match(/^\/flags\/([a-z]{2})\.svg$/);
      if (flag) return serveFile(res, path.join(root, 'node_modules/flag-icons/flags/4x3', `${flag[1]}.svg`));
      const rel = p === '/' ? 'index.html' : p.slice(1);
      if (/^[\w.-]+$/.test(rel)) return serveFile(res, path.join(root, 'public', rel));
    }
    json(res, 404, { error: 'Not found' });
  });

  schedule();
  api.state.snapshot(now());
  server.on('close', () => { clearTimeout(timer); clearInterval(safety); clearInterval(ticker); clearInterval(snapper); });
  return { server, db, settle: api.settle, state: api.state };
}

if (require.main === module) {
  const { server } = createServer();
  server.listen(cfg.PORT, () => {
    console.log(`Capture the World running on http://localhost:${cfg.PORT}`);
    if (cfg.CYCLE_MS !== cfg.DAY_MS) console.log(`DEV MODE: cycles last ${cfg.CYCLE_MS / 60000} minutes instead of 24h`);
  });
}

module.exports = { createServer };
