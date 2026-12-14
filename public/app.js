/* global Globe, topojson */
'use strict';

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const flag = (code) => `/flags/${String(code).toLowerCase()}.svg`;
const pct = (x) => (x == null ? '—' : x < 0.001 && x > 0 ? '<0.1%' : `${(x * 100).toFixed(1)}%`);
const pad = (n) => String(n).padStart(2, '0');
const fmtDur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };

let S = null;               // latest server summary
let clockOffset = 0;        // serverNow - Date.now()
let token = localStorage.getItem('ctw_token');
let me = null;
const byCode = new Map();   // code -> compact country
const keyToCode = new Map(); // map feature key -> code
let selected = null;
let animating = null;       // code being eliminated on the globe
let flashOn = false;

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Error ${res.status}`);
  return body;
}

// ---------- globe ----------
const COLORS = { danger: '#ff2d55', neutral: 'rgba(122,127,143,0.35)', inert: 'rgba(40,46,60,0.55)', flash: '#ffffff' };
function scoreColor(score) {
  const alive = S ? S.standings : [];
  if (!alive.length) return '#19e3b1';
  const lo = alive[alive.length - 1].score, hi = alive[0].score;
  const t = hi === lo ? 0.6 : (score - lo) / (hi - lo);
  // red -> amber -> teal
  const stops = [[255, 77, 109], [255, 176, 32], [25, 227, 177]];
  const seg = t < 0.5 ? 0 : 1, lt = t < 0.5 ? t * 2 : (t - 0.5) * 2;
  const c = stops[seg].map((v, i) => Math.round(v + (stops[seg + 1][i] - v) * lt));
  return `rgba(${c[0]},${c[1]},${c[2]},0.85)`;
}
const featKey = (f) => f.id || f.properties.name;

const globe = Globe()(document.getElementById('globe'))
  .backgroundColor('rgba(0,0,0,0)')
  .showAtmosphere(true).atmosphereColor('#ff3b6b').atmosphereAltitude(0.18)
  .polygonsTransitionDuration(900)
  .polygonCapColor((f) => capColor(f))
  .polygonSideColor((f) => (stateOf(f) === 'eliminated' ? 'rgba(80,80,90,0.15)' : 'rgba(255,255,255,0.05)'))
  .polygonStrokeColor((f) => (me && codeOf(f) === me.countryCode ? '#ffd34d' : 'rgba(10,12,20,0.8)'))
  .polygonAltitude((f) => altOf(f))
  .polygonLabel((f) => labelOf(f))
  .onPolygonClick((f) => { const c = codeOf(f); if (c) openDash(c); })
  .ringColor(() => (t) => `rgba(255,45,85,${1 - t})`)
  .ringMaxRadius((d) => d.big ? 25 : 4).ringPropagationSpeed((d) => d.big ? 8 : 2).ringRepeatPeriod((d) => d.big ? 400 : 1100);
globe.globeMaterial().color.set('#0a1430');
globe.globeMaterial().emissive.set('#050a1a');
globe.controls().autoRotate = true;
globe.controls().autoRotateSpeed = 0.35;
globe.pointOfView({ lat: 25, lng: 10, altitude: 2.4 });

let features = [];
const centroids = new Map();
function codeOf(f) { return keyToCode.get(featKey(f)); }
function stateOf(f) { const c = byCode.get(codeOf(f)); return c ? c.status : 'inert'; }
function capColor(f) {
  const code = codeOf(f), c = byCode.get(code);
  if (!c) return COLORS.inert;
  if (code === animating) return flashOn ? COLORS.flash : COLORS.danger;
  if (c.status === 'eliminated') return COLORS.neutral;
  if (c.inDanger) return COLORS.danger;
  return scoreColor(c.score);
}
function altOf(f) {
  const code = codeOf(f), c = byCode.get(code);
  if (!c || c.status === 'eliminated') return 0.004;
  if (code === animating) return 0.06;
  const base = 0.008 + Math.min(c.territoryPct, 200) / 200 * 0.04;
  return code === selected ? base + 0.03 : base;
}
function labelOf(f) {
  const c = byCode.get(codeOf(f));
  if (!c) return `<div class="glabel">${esc(f.properties.name)} · not playable</div>`;
  const st = c.status === 'eliminated' ? `Eliminated · Day ${c.eliminatedDay}` : `#${c.rank} · score ${c.score.toFixed(2)}${c.inDanger ? ' · IN DANGER' : ''}`;
  return `<div style="background:rgba(8,10,22,.9);padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.15);font:600 12px Inter"><img src="${flag(c.code)}" style="width:18px;vertical-align:-3px;margin-right:6px">${esc(c.name)}<br><span style="color:#8b93ad">${st}</span></div>`;
}
function centroidOf(f) {
  const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  let best = null, bestArea = -1;
  for (const p of polys) {
    const ring = p[0];
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (const [x, y] of ring) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const a = (maxX - minX) * (maxY - minY);
    if (a > bestArea) { bestArea = a; best = { lng: (minX + maxX) / 2, lat: (minY + maxY) / 2 }; }
  }
  return best;
}
function refreshGlobe() {
  globe.polygonsData(features);
  const rings = S ? S.standings.filter((c) => c.inDanger).map((c) => ({ ...centroids.get(c.code) })).filter((r) => r.lat != null) : [];
  if (animating && centroids.get(animating)) rings.push({ ...centroids.get(animating), big: true });
  globe.ringsData(rings);
}

// ---------- rendering ----------
function rowHtml(c, i) {
  const out = c.status === 'eliminated';
  const cls = ['row', c.inDanger ? 'danger' : '', out ? 'out' : '', me && me.countryCode === c.code ? 'mine' : ''].join(' ');
  const right = out ? `Day ${c.eliminatedDay}` : c.score.toFixed(2);
  const w = out ? 0 : Math.max(2, Math.min(100, c.score));
  return `<li class="${cls}" data-code="${c.code}"><span class="rk">${out ? '✕' : `#${c.rank}`}</span><img src="${flag(c.code)}" alt="" loading="lazy"><span class="nm">${esc(c.name)}</span><span class="sc">${right}</span><div class="bar"><i style="width:${w}%"></i></div></li>`;
}

function renderBoard() {
  if (!S) return;
  const q = $('#search').value.trim().toLowerCase();
  const f = (c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q;
  const alive = S.standings.filter(f).map(rowHtml).join('');
  const out = S.eliminated.filter(f).map(rowHtml).join('');
  $('#board').innerHTML = alive + (out ? `<li class="board-sep">Eliminated</li>${out}` : '');
}

function renderDanger() {
  if (!S) return;
  const list = S.standings.filter((c) => c.inDanger).reverse();
  $('#dangerList').innerHTML = list.length ? list.map((c) => `
    <li class="row danger danger-row" data-code="${c.code}">
      <img src="${flag(c.code)}" alt=""><span class="nm">${esc(c.name)}<br><span class="chance">#${c.rank} · ${pct(c.eliminationChance)} chance (est.)</span></span><span class="sc">${c.score.toFixed(2)}</span>
    </li>`).join('') : '<li class="empty">No country is in danger.</li>';
}

function renderStats() {
  if (!S) return;
  $('#dayBadge').textContent = S.champion ? 'GAME OVER' : `DAY ${S.day}`;
  $('#stRemaining').textContent = S.totals.remaining;
  $('#stEliminated').textContent = S.totals.eliminated;
  $('#stDanger').textContent = S.totals.inDanger;
  const L = S.champion || S.leading;
  $('#stLeader').innerHTML = L ? `<img src="${flag(L.code)}" style="width:22px;border-radius:2px"> ${esc(L.name)}` : '—';
  $('#stLeader').parentElement.dataset.code = L ? L.code : '';
}

let lastDigits = '';
function tickCountdown() {
  const box = $('#countdown');
  if (!S) return;
  if (S.champion) {
    box.querySelector('.cd-title').textContent = `${S.champion.name.toUpperCase()} HAS CAPTURED THE WORLD`;
    return;
  }
  const left = S.nextEliminationAt - (Date.now() + clockOffset);
  const str = fmtDur(left).replace(/:/g, '');
  const ds = box.querySelectorAll('.cd-digits .d');
  for (let i = 0; i < 6; i++) {
    if (lastDigits[i] !== str[i]) { ds[i].textContent = str[i]; ds[i].classList.remove('tick'); void ds[i].offsetWidth; ds[i].classList.add('tick'); }
  }
  lastDigits = str;
  box.classList.toggle('urgent', left < 3600 * 1000 && left > 0);
  box.classList.toggle('zero', left <= 0);
  const at = new Date(S.nextEliminationAt);
  $('#cdSub').textContent = `${at.toUTCString().replace(' GMT', ' UTC')} · ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} your time`;
  if (selected && !$('#dash').classList.contains('hidden')) {
    const el = document.getElementById('dashLeft');
    if (el) el.textContent = fmtDur(left);
  }
}

function applySummary(s) {
  S = s;
  clockOffset = s.serverNow - Date.now();
  byCode.clear();
  for (const c of [...s.standings, ...s.eliminated]) {
    byCode.set(c.code, c);
    keyToCode.set(c.numericId || c.name, c.code);
  }
  renderStats(); renderDanger(); renderBoard(); refreshGlobe(); renderPlayer();
}

// ---------- history ----------
let historyCache = [];
async function loadHistory() {
  const { history } = await api('/api/history');
  historyCache = history;
  $('#history').innerHTML = history.length ? history.map((h) => h.outcome === 'no_contest' ? `
    <div class="hist"><div class="hist-day">DAY ${h.day}</div><div class="hint" style="margin:4px 0 0">No elimination: no player actions were recorded that day.</div></div>` : `
    <div class="hist">
      <div class="hist-top"><img src="${flag(h.code)}" alt=""><div><div class="hist-day">DAY ${h.day}</div><div class="hist-name">${esc(h.name)}</div></div></div>
      <dl>
        <dt>Final survival score</dt><dd>${h.finalScore.toFixed(2)}</dd>
        <dt>Final ranking</dt><dd>#${h.finalRank} of ${h.countriesInCycle}</dd>
        <dt>Final territory</dt><dd>${h.territoryPct}%</dd>
        <dt>Players who defended it</dt><dd>${h.defendersTotal}</dd>
        <dt>Most successful attackers</dt><dd>${h.topAttackers.length ? h.topAttackers.map((a) => `<img src="${flag(a.code)}" title="${esc(a.name)}" style="width:16px;vertical-align:-2px"> ${esc(a.name)} (${a.wins})`).join('<br>') : 'none'}</dd>
      </dl>
      <button class="replay" data-day="${h.day}">▶ Replay elimination</button>
    </div>`).join('') : '<div class="empty">No country has been eliminated yet. The first elimination is at 00:00 UTC.</div>';
}

// ---------- dashboard ----------
async function openDash(code) {
  selected = code; refreshGlobe();
  const c = centroids.get(code);
  if (c) { globe.controls().autoRotate = false; globe.pointOfView({ ...c, altitude: 1.7 }, 1000); }
  $('#dash').classList.remove('hidden');
  $('#dashBody').innerHTML = '<div class="empty">Loading…</div>';
  try { renderDash(await api(`/api/country/${code}`)); } catch (e) { $('#dashBody').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}
function closeDash() { $('#dash').classList.add('hidden'); selected = null; globe.controls().autoRotate = true; refreshGlobe(); }

function miniList(list, emptyText) {
  return list.length ? `<ul class="mini">${list.map((x) => `<li><img src="${flag(x.code)}" alt="">${esc(x.name)}<span>${x.attacks} attacks · ${x.wins} won</span></li>`).join('')}</ul>` : `<div class="hint">${emptyText}</div>`;
}

function renderDash(d) {
  const pill = { Safe: 'safe', 'In danger': 'danger', Eliminated: 'out', Champion: 'champ' }[d.statusLabel];
  const alive = d.status === 'alive';
  const mine = me && me.countryCode === d.code;
  const canFight = me && me.countryStatus === 'alive';
  const parts = [['Territory (40%)', d.scoreParts.territory], ['Defence (25%)', d.scoreParts.defence], ['Participation (20%)', d.scoreParts.participation], ['Battle performance (15%)', d.scoreParts.battle]];
  $('#dashBody').innerHTML = `
    <div class="d-head"><img src="${flag(d.code)}" alt="">
      <div><div class="d-name">${esc(d.name)}</div><span class="pill ${pill}">${d.statusLabel.toUpperCase()}${d.eliminatedDay ? ` · DAY ${d.eliminatedDay}` : ''}</span></div></div>
    <div class="d-grid">
      <div class="stat"><div class="v">${d.rank ? `#${d.rank}` : '—'}</div><div class="k">Survival rank${d.rank ? ` of ${d.ranked}` : ''}</div></div>
      <div class="stat"><div class="v" id="dashLeft">${d.timeRemainingMs != null ? fmtDur(d.timeRemainingMs) : '—'}</div><div class="k">Until elimination</div></div>
      <div class="stat"><div class="v">${d.score.toFixed(2)}</div><div class="k">Survival score</div></div>
      <div class="stat"><div class="v">${d.territoryPct}%</div><div class="k">Territory (${d.ownedTiles}/${d.startingTiles} tiles)</div></div>
      <div class="stat"><div class="v">${d.activeAttackers}</div><div class="k">Active attackers (15 min)</div></div>
      <div class="stat"><div class="v">${d.activeDefenders}</div><div class="k">Active defenders (15 min)</div></div>
      <div class="stat"><div class="v">${d.cycle.participants}</div><div class="k">Players fighting today</div></div>
      <div class="stat"><div class="v">${d.cycle.defencesHeld}/${d.cycle.attacksReceived}</div><div class="k">Attacks repelled today</div></div>
    </div>
    ${alive ? `<div class="prob">Elimination chance tonight: <b>${pct(d.eliminationChance)}</b>
      <small>Estimate from the game's documented model (see How it works), based on current standings. Not a guaranteed prediction.</small></div>` : ''}
    <div class="parts">${parts.map(([k, v]) => `<div class="part"><span>${k}</span><span class="track"><i style="width:${v}%"></i></span><span>${v.toFixed(0)}%</span></div>`).join('')}</div>
    ${d.tiles.length ? `<div style="margin-top:12px"><h4 style="margin:0;font-size:11px;color:#8b93ad;text-transform:uppercase;letter-spacing:.1em">Tiles held (number = defence)</h4>
      <div class="tiles">${d.tiles.map((t) => `<span class="${t.home !== d.code ? 'foreign' : ''}" title="${t.home !== d.code ? `Captured from ${esc(t.home)}` : 'Home tile'}">${Math.round(t.defence)}</span>`).join('')}</div></div>` : ''}
    <div class="d-cols">
      <div><h4>Top 3 attacking ${esc(d.name)} today</h4>${miniList(d.topAttackingIt, 'Nobody has attacked it today.')}</div>
      <div><h4>Top 3 ${esc(d.name)} is attacking</h4>${miniList(d.topItAttacks, 'It has not attacked anyone today.')}</div>
    </div>
    <div class="d-actions">
      ${alive && mine && canFight ? '<button class="btn def" data-act="reinforce">🛡 Defend (reinforce weakest tile)</button>' : ''}
      ${alive && !mine && canFight && !S.champion ? `<button class="btn" data-act="attack" data-target="${d.code}">⚔ Attack ${esc(d.name)}</button>` : ''}
      ${!me && alive ? `<button class="btn def" data-act="joinThis" data-code="${d.code}">Fight for ${esc(d.name)}</button>` : ''}
      ${!alive ? `<span class="hint">Eliminated countries can't attack or be attacked. Their land is neutral: capture it from the Play panel.</span>` : ''}
    </div>
    <div class="msg" id="dashMsg"></div>`;
}

// ---------- player ----------
function renderPlayer() {
  const box = $('#playerBox');
  if (!S) return;
  if (!me) {
    if (box.dataset.mode === 'join') return; // keep form state
    box.dataset.mode = 'join';
    const opts = S.standings.slice().sort((a, b) => a.name.localeCompare(b.name)).map((c) => `<option value="${c.code}">${esc(c.name)}</option>`).join('');
    box.innerHTML = `<h2>⚔ Join the fight</h2><p class="hint">Pick a country and help it survive.</p>
      <input class="field" id="pName" maxlength="24" placeholder="Player name">
      <select class="field" id="pCountry">${opts}</select>
      <button class="btn wide" id="pJoin">Join</button><div class="msg" id="pMsg"></div>`;
    return;
  }
  box.dataset.mode = 'me';
  const c = byCode.get(me.countryCode);
  const out = !c || c.status === 'eliminated';
  if (out) {
    const opts = S.standings.slice().sort((a, b) => a.name.localeCompare(b.name)).map((x) => `<option value="${x.code}">${esc(x.name)}</option>`).join('');
    if (box.dataset.out === me.countryCode) return;
    box.dataset.out = me.countryCode;
    box.innerHTML = `<h2>☠ ${esc(me.countryName)} fell</h2><p class="hint">Your country was eliminated. Join a surviving country to keep fighting.</p>
      <select class="field" id="pCountry">${opts}</select><button class="btn wide" id="pRejoin">Join country</button><div class="msg" id="pMsg"></div>`;
    return;
  }
  box.dataset.out = '';
  const keepMsg = $('#pMsg') ? $('#pMsg').outerHTML : '<div class="msg" id="pMsg"></div>';
  box.innerHTML = `<h2>Your country</h2>
    <div class="me"><img src="${flag(c.code)}" alt=""><div><b>${esc(c.name)}</b><br><span class="hint">${esc(me.name)} · #${c.rank} · ${c.score.toFixed(2)} pts${c.inDanger ? ' · <span style="color:#ff2d55">IN DANGER</span>' : ''}</span></div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn def" data-act="reinforce">🛡 Defend</button>
      <button class="btn ghost" data-act="dash" data-code="${c.code}">Dashboard</button>
      ${S.neutralTiles ? `<button class="btn ghost" data-act="attack" data-target="NEUTRAL">🏳 Capture neutral (${S.neutralTiles})</button>` : ''}
    </div>
    <p class="hint" style="margin-top:8px">Attack another country by clicking it on the globe.</p>${keepMsg}`;
}

async function loadMe() {
  if (!token) return;
  const r = await api('/api/me').catch(() => ({ player: null }));
  me = r.player;
  if (!me) { token = null; localStorage.removeItem('ctw_token'); }
}

async function doJoin(country, name) {
  const r = await api('/api/join', { method: 'POST', body: JSON.stringify({ name, country }) });
  token = r.token; localStorage.setItem('ctw_token', token); me = r.player;
  $('#playerBox').dataset.mode = '';
  renderPlayer(); refreshGlobe();
}

async function act(kind, target, msgEl) {
  try {
    if (kind === 'reinforce') {
      const r = await api('/api/reinforce', { method: 'POST' });
      msg(msgEl, `Tile reinforced to ${Math.round(r.defence)} defence.`, 'ok');
    } else {
      const r = await api('/api/attack', { method: 'POST', body: JSON.stringify({ target }) });
      msg(msgEl, r.won ? `Victory! Tile captured (${r.chance}% odds).` : `Attack repelled (${r.chance}% odds). Their tile is weaker now.`, r.won ? 'ok' : 'err');
    }
    if (selected) api(`/api/country/${selected}`).then(renderDash).then(() => msg($('#dashMsg'), msgEl?.textContent, msgEl?.className.includes('err') ? 'err' : 'ok')).catch(() => {});
  } catch (e) { msg(msgEl, e.message, 'err'); }
}
function msg(el, text, kind) { if (el && !el.isConnected && el.id) el = document.getElementById(el.id); if (!el) return; el.textContent = text || ''; el.className = `msg ${kind || ''}`; }

// ---------- live feed ----------
function ticker(html) {
  const t = $('#ticker');
  const el = document.createElement('div');
  el.className = 'tick-item'; el.innerHTML = html;
  t.prepend(el);
  while (t.children.length > 1) t.lastChild.remove();
}
function onBattle(b) {
  const a = byCode.get(b.attacker), d = b.target ? byCode.get(b.target) : null;
  if (!a) return;
  const who = `<img src="${flag(a.code)}" alt="">${esc(a.name)}`;
  const vs = d ? `<img src="${flag(d.code)}" alt="">${esc(d.name)}` : 'neutral land';
  ticker(b.won ? `${who} captured a tile from ${vs}` : d ? `${vs} repelled ${who}` : `${who} failed to capture neutral land`);
}

// ---------- elimination announcement ----------
const announceQueue = [];
let announcing = false;
function queueAnnouncement(rec) { announceQueue.push(rec); if (!announcing) nextAnnouncement(); }

async function nextAnnouncement() {
  const rec = announceQueue.shift();
  if (!rec) { announcing = false; return; }
  announcing = true;
  localStorage.setItem('ctw_seen_day', String(Math.max(rec.day, Number(localStorage.getItem('ctw_seen_day') || 0))));
  closeDash();
  if (rec.outcome !== 'eliminated') {
    ticker(`Day ${rec.day} ended with no elimination: no battles were recorded.`);
    return nextAnnouncement();
  }
  const ov = $('#announce');
  $('#annDay').textContent = `DAY ${rec.day}`;
  $('#annFlag').src = flag(rec.code);
  $('#annName').textContent = rec.name;
  $('#annVerdict').textContent = 'HAS BEEN ELIMINATED';
  const st = rec.stats && rec.stats.loser ? rec.stats.loser : {};
  const cells = [
    ['Final ranking', `#${rec.finalRank} of ${rec.countriesInCycle}`],
    ['Survival score', rec.finalScore.toFixed(2)],
    ['Final territory', `${rec.territoryPct}%`],
    ['Attacks repelled', st.attacksReceived != null ? `${st.defencesHeld}/${st.attacksReceived}` : '—'],
    ['Attacks won', st.attacksMade != null ? `${st.attacksWon}/${st.attacksMade}` : '—'],
    ['Players who defended it', rec.defendersTotal],
  ];
  const top = rec.topAttackers.length ? rec.topAttackers.map((a) => `<img src="${flag(a.code)}" style="width:18px;vertical-align:-3px"> ${esc(a.name)} (${a.wins})`).join(' · ') : 'No successful attacks';
  $('#annStats').innerHTML = cells.map(([k, v], i) => `<div class="stat" style="animation-delay:${4.2 + i * 0.25}s"><div class="v">${esc(v)}</div><div class="k">${k}</div></div>`).join('')
    + `<div class="stat wide" style="animation-delay:${4.2 + cells.length * 0.25}s"><div class="k">Most successful attackers</div><div style="margin-top:4px;font-size:13px">${top}</div></div>`;
  // restart CSS animations
  ov.classList.add('hidden'); void ov.offsetWidth; ov.classList.remove('hidden');

  // Globe sequence: fly there, flash, then sink into neutral.
  const wasAlive = byCode.get(rec.code);
  if (wasAlive) { wasAlive.status = 'alive'; wasAlive.inDanger = true; }
  animating = rec.code;
  globe.controls().autoRotate = false;
  const c = centroids.get(rec.code);
  if (c) globe.pointOfView({ ...c, altitude: 1.5 }, 1400);
  refreshGlobe();
  let n = 0;
  const flashTimer = setInterval(() => { flashOn = !flashOn; refreshGlobe(); if (++n >= 10) clearInterval(flashTimer); }, 260);
  setTimeout(async () => {
    clearInterval(flashTimer); flashOn = false; animating = null;
    try { applySummary(await api('/api/state')); } catch (_) { /* SSE will catch up */ }
    if (byCode.get(rec.code)) { byCode.get(rec.code).status = 'eliminated'; byCode.get(rec.code).eliminatedDay = rec.day; }
    globe.polygonsTransitionDuration(2500); refreshGlobe();
    setTimeout(() => globe.polygonsTransitionDuration(900), 2600);
    loadHistory();
  }, 3000);
}
$('#annClose').onclick = () => { $('#announce').classList.add('hidden'); globe.controls().autoRotate = true; nextAnnouncement(); };

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const row = e.target.closest('[data-code]');
  const actBtn = e.target.closest('[data-act]');
  if (actBtn) {
    const a = actBtn.dataset.act;
    const msgEl = actBtn.closest('#dash') ? $('#dashMsg') : $('#pMsg');
    if (a === 'reinforce') return act('reinforce', null, msgEl);
    if (a === 'attack') return act('attack', actBtn.dataset.target, msgEl);
    if (a === 'dash') return openDash(actBtn.dataset.code);
    if (a === 'joinThis') { closeDash(); $('#pCountry').value = actBtn.dataset.code; $('#pName').focus(); return; }
  }
  if (e.target.id === 'pJoin') {
    try { await doJoin($('#pCountry').value, $('#pName').value); } catch (err) { msg($('#pMsg'), err.message, 'err'); }
    return;
  }
  if (e.target.id === 'pRejoin') {
    try { await doJoin($('#pCountry').value, me.name); } catch (err) { msg($('#pMsg'), err.message, 'err'); }
    return;
  }
  if (e.target.classList.contains('replay')) {
    const h = historyCache.find((x) => x.day === Number(e.target.dataset.day));
    if (h) queueAnnouncement(h);
    return;
  }
  if (row && !e.target.closest('#dash')) openDash(row.dataset.code);
});
$('#dashClose').onclick = closeDash;
$('#dash').addEventListener('click', (e) => { if (e.target.id === 'dash') closeDash(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDash(); });
$('#search').addEventListener('input', renderBoard);
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button, .tab').forEach((x) => x.classList.remove('on'));
  b.classList.add('on'); $(`#tab-${b.dataset.tab}`).classList.add('on');
  if (b.dataset.tab === 'history') loadHistory();
}));

// Live updates: WebSocket on Cloudflare, Server-Sent Events on the Node server.
const handlers = {
  state: (d) => { if (!animating) applySummary(d); },
  elimination: (d) => queueAnnouncement(d),
  battle: (d) => onBattle(d),
};
function connect() {
  let opened = false;
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
  ws.onopen = () => { opened = true; };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (handlers[m.event]) handlers[m.event](m.data); };
  ws.onclose = () => { if (opened) setTimeout(connect, 3000); else connectSse(); };
}
function connectSse() {
  const es = new EventSource('/api/events');
  for (const [name, fn] of Object.entries(handlers)) es.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  es.onerror = () => { es.close(); setTimeout(connectSse, 3000); };
}
// Refresh now and then even when nothing happens (the elimination chance moves with time).
setInterval(() => { if (!animating) api('/api/state').then(applySummary).catch(() => {}); }, 60000);

// ---------- boot ----------
(async function boot() {
  const topo = await (await fetch('/data/countries-110m.json')).json();
  features = topojson.feature(topo, topo.objects.countries).features.filter((f) => f.properties.name !== 'Antarctica');
  await loadMe();
  applySummary(await api('/api/state'));
  for (const f of features) { const code = codeOf(f); if (code) centroids.set(code, centroidOf(f)); }
  refreshGlobe();
  setInterval(tickCountdown, 250);
  connect();
  // Missed an elimination while away? Show the latest one once.
  await loadHistory();
  const seen = Number(localStorage.getItem('ctw_seen_day') || 0);
  const latest = historyCache.find((h) => h.outcome === 'eliminated');
  if (latest && latest.day > seen && Date.now() + clockOffset - latest.processedAt < 24 * 3600 * 1000) {
    queueAnnouncement(latest);
  } else if (latest) localStorage.setItem('ctw_seen_day', String(latest.day));
})();
