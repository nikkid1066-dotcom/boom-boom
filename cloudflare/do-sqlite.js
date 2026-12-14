'use strict';
// Makes a Durable Object's SQLite storage look like node:sqlite, so the game code runs unchanged.
function wrap(storage) {
  const sql = storage.sql;
  return {
    exec: (query) => { sql.exec(query); },
    prepare: (query) => ({
      get: (...args) => sql.exec(query, ...args).toArray()[0],
      all: (...args) => sql.exec(query, ...args).toArray(),
      run: (...args) => { const c = sql.exec(query, ...args); c.toArray(); return { changes: c.rowsWritten }; },
    }),
    // One Durable Object instance handles every request in order, and this makes each
    // multi-step change (an attack, an elimination) all-or-nothing.
    transactionSync: (fn) => storage.transactionSync(fn),
  };
}
module.exports = { wrap };
