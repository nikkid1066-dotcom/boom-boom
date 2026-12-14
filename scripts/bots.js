#!/usr/bin/env node
'use strict';
// DEV/TEST ONLY. Simulated players that play through the public API, so you can watch
// the danger zone and elimination work locally. Never run this against a real game:
// its battles would count as real ones.
//   node scripts/bots.js [baseUrl] [players]
const base = process.argv[2] || 'http://localhost:3000';
const N = Number(process.argv[3] || 40);
if (process.env.NODE_ENV === 'production') { console.error('bots.js refuses to run with NODE_ENV=production'); process.exit(1); }

async function call(path, token, body) {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}
const pick = (a) => a[Math.floor(Math.random() * a.length)];

(async () => {
  const state = await call('/api/state');
  const codes = state.standings.map((c) => c.code);
  // Concentrate bots in a handful of countries so standings separate.
  const homes = codes.sort(() => Math.random() - 0.5).slice(0, Math.min(25, codes.length));
  const bots = [];
  for (let i = 0; i < N; i++) {
    const j = await call('/api/join', null, { name: `bot${i}`, country: pick(homes) });
    if (j.token) bots.push({ token: j.token, country: j.player.countryCode });
    else console.log('join failed:', j.error);
  }
  console.log(`${bots.length} bots playing against ${base}`);
  for (;;) {
    const s = await call('/api/state');
    const alive = s.standings.map((c) => c.code);
    for (const b of bots) {
      const r = Math.random();
      let res;
      if (!alive.includes(b.country)) {
        const j = await call('/api/join', b.token, { name: 'bot', country: pick(alive) });
        if (j.player) b.country = j.player.countryCode;
        continue;
      }
      if (r < 0.3) res = await call('/api/reinforce', b.token, {});
      else if (r < 0.4 && s.neutralTiles) res = await call('/api/attack', b.token, { target: 'NEUTRAL' });
      else res = await call('/api/attack', b.token, { target: pick(alive.filter((c) => c !== b.country)) });
      if (res.error && !/Cooldown/.test(res.error)) console.log(res.error);
    }
    await new Promise((r) => setTimeout(r, 2200));
  }
})();
