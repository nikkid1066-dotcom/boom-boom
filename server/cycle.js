'use strict';
const { getMeta } = require('./db');

// Day d covers [epoch + (d-1)*CYCLE_MS, epoch + d*CYCLE_MS). In production CYCLE_MS is 24h
// and epoch is a UTC midnight, so every cycle ends at exactly 00:00 UTC.
function clock(db, cfg) {
  const epoch = Number(getMeta(db, 'epoch'));
  if (!Number.isFinite(epoch)) throw new Error('World not seeded');
  const C = cfg.CYCLE_MS;
  return {
    epoch,
    dayAt: (t) => Math.floor((t - epoch) / C) + 1,
    start: (d) => epoch + (d - 1) * C,
    end: (d) => epoch + d * C,
  };
}

module.exports = { clock };
