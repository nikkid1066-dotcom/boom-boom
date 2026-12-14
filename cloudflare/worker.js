// Cloudflare entry point.
// - Static files (dist/) are served by Workers Static Assets.
// - Every /api request goes to ONE Durable Object ("world"), which owns the game database
//   (SQLite in the Durable Object) and handles requests one at a time, so there are no races.
// - The Durable Object's alarm fires at each 00:00 UTC deadline: server-side UTC scheduling.
//   A cron trigger also pokes it every 15 minutes as a safety net.
import { DurableObject } from 'cloudflare:workers';
import cfg from '../server/config.js';
import { SCHEMA } from '../server/db.js';
import { createApi } from '../server/api.js';
import { wrap } from './do-sqlite.js';

const SNAPSHOT_KEY = 'last_snapshot';

export class GameDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = wrap(ctx.storage);
    this.db.exec(SCHEMA);
    this.pendingBroadcast = null;
    this.api = createApi({
      db: this.db, cfg, now: () => Date.now(),
      broadcast: (event, data) => this.broadcast(event, data),
    });
  }

  broadcast(event, data) {
    const msg = JSON.stringify({ event, data });
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(msg); } catch (_) { /* closed */ } }
  }

  // Push fresh standings to everyone at most once a second after something changes.
  stateSoon() {
    if (this.pendingBroadcast || this.ctx.getWebSockets().length === 0) return;
    this.pendingBroadcast = setTimeout(() => {
      this.pendingBroadcast = null;
      this.broadcast('state', this.api.state.summary(Date.now()));
    }, 1000);
  }

  async ensureAlarm() {
    const now = Date.now();
    const want = Math.min(this.api.nextDeadline() + 25, now + cfg.SNAPSHOT_EVERY_MS);
    const have = await this.ctx.storage.getAlarm();
    if (have == null || have > want) await this.ctx.storage.setAlarm(want);
  }

  async alarm() {
    const now = Date.now();
    const records = this.api.settle();
    const last = (await this.ctx.storage.get(SNAPSHOT_KEY)) || 0;
    if (now - last >= cfg.SNAPSHOT_EVERY_MS - 1000) {
      this.api.state.snapshot(now);
      await this.ctx.storage.put(SNAPSHOT_KEY, now);
    }
    if (records.length) this.stateSoon();
    await this.ctx.storage.setAlarm(Math.min(this.api.nextDeadline() + 25, now + cfg.SNAPSHOT_EVERY_MS));
  }

  async fetch(request) {
    await this.ensureAlarm();
    const url = new URL(request.url);
    if (url.pathname === '/api/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ event: 'state', data: this.api.state.summary(Date.now()) }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/internal/settle') {
      this.api.settle();
      return new Response('ok');
    }
    const token = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '') || null;
    const r = await this.api.handle({
      method: request.method,
      path: url.pathname,
      token,
      ip: request.headers.get('CF-Connecting-IP') || '?',
      readBody: async () => {
        const text = await request.text();
        if (text.length > 10000) return {};
        try { return text ? JSON.parse(text) : {}; } catch { return {}; }
      },
    });
    if (request.method === 'POST' && r && r.status === 200) this.stateSoon();
    if (!r) return Response.json({ error: 'Not found' }, { status: 404 });
    return Response.json(r.body, { status: r.status, headers: { 'Cache-Control': 'no-store' } });
  }

  webSocketMessage() { /* clients only listen */ }
  webSocketClose(ws, code) { try { ws.close(code, 'bye'); } catch (_) { /* already closed */ } }
}

const world = (env) => env.GAME.get(env.GAME.idFromName('world'));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return world(env).fetch(request);
    return env.ASSETS.fetch(request);
  },
  async scheduled(_event, env) {
    await world(env).fetch('https://internal/internal/settle');
  },
};
