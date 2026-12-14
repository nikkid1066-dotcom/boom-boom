'use strict';
const world = require('world-atlas/countries-110m.json');
const iso = require('i18n-iso-countries');
const { tx, getMeta, setMeta } = require('./db');

// Map shapes with no ISO numeric id in the map data.
const MANUAL = { Kosovo: 'XK' };
// Not playable: no permanent population / not a country.
const EXCLUDED = new Set(['AQ', 'TF']);

function playableCountries() {
  const seen = new Set();
  const out = [];
  for (const g of world.objects.countries.geometries) {
    const name = g.properties.name;
    const code = g.id ? iso.numericToAlpha2(g.id) : MANUAL[name];
    if (!code || EXCLUDED.has(code) || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, name, numericId: g.id || null });
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

// Creates the countries and their equal starting territory once.
function seedWorld(db, cfg, now) {
  if (getMeta(db, 'seeded')) return false;
  tx(db, () => {
    const insC = db.prepare('INSERT INTO countries (code, name, numeric_id, starting_tiles) VALUES (?, ?, ?, ?)');
    const insT = db.prepare('INSERT INTO tiles (home_code, owner_code, defence) VALUES (?, ?, ?)');
    for (const c of playableCountries()) {
      insC.run(c.code, c.name, c.numericId, cfg.TILES_PER_COUNTRY);
      for (let i = 0; i < cfg.TILES_PER_COUNTRY; i++) insT.run(c.code, c.code, cfg.BASE_TILE_DEFENCE);
    }
    // Day 1 ends at the first cycle boundary (00:00 UTC in production) after the world is created.
    const epoch = Math.floor(now / cfg.CYCLE_MS) * cfg.CYCLE_MS;
    if (!getMeta(db, 'epoch')) setMeta(db, 'epoch', epoch);
    setMeta(db, 'seeded', '1');
  });
  return true;
}

module.exports = { playableCountries, seedWorld };
