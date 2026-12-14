#!/usr/bin/env node
'use strict';
// Builds dist/: the static website that Cloudflare serves (public/ + vendor files + flags).
const fs = require('node:fs');
const path = require('node:path');
const { STATIC } = require('./assets');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), dist, { recursive: true });
for (const [url, file] of Object.entries(STATIC)) {
  const out = path.join(dist, url);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(path.join(root, file), out);
}
fs.cpSync(path.join(root, 'node_modules/flag-icons/flags/4x3'), path.join(dist, 'flags'), { recursive: true });
console.log('Built dist/');
