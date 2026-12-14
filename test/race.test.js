'use strict';
// Many processes try to run the same elimination at the same instant.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const cfg = require('../server/config');
const { open } = require('../server/db-node');
const { seedWorld } = require('../server/countries');
const game = require('../server/game');
const { clock } = require('../server/cycle');
const { T0 } = require('./helpers');

test('concurrent processes record exactly one elimination for a day', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctw-'));
  const dbPath = path.join(dir, 'race.db');
  const db = open(dbPath);
  const c0 = { ...cfg, ACTION_COOLDOWN_MS: 0 };
  seedWorld(db, c0, T0);
  const tok = game.join(db, c0, { name: 'x', countryCode: 'FR' }, T0).token;
  for (let i = 0; i < 5; i++) game.attack(db, c0, tok, 'DE', T0 + i);
  const end = clock(db, c0).end(3);
  db.close();

  const script = `
    const cfg = require(${JSON.stringify(path.resolve(__dirname, '../server/config'))});
    const { open } = require(${JSON.stringify(path.resolve(__dirname, '../server/db-node'))});
    const { processDue } = require(${JSON.stringify(path.resolve(__dirname, '../server/elimination'))});
    const db = open(${JSON.stringify(dbPath)});
    const wait = ${Date.now() + 1500} - Date.now(); 
    setTimeout(() => { const r = processDue(db, cfg, ${end}); process.stdout.write(JSON.stringify(r.map(x => x.day))); }, wait);
  `;
  const N = 8;
  const outs = await Promise.all(Array.from({ length: N }, () => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--no-warnings', '-e', script]);
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
  })));
  const decided = outs.flat().sort();
  assert.deepStrictEqual(decided, [1, 2, 3], `each day decided by exactly one process, got ${JSON.stringify(outs)}`);

  const check = open(dbPath);
  assert.strictEqual(check.prepare('SELECT COUNT(*) n FROM eliminations').get().n, 3);
  assert.strictEqual(check.prepare("SELECT COUNT(*) n FROM countries WHERE status='eliminated'").get().n, 1);
  check.close();
});
