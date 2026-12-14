# Capture the World

A global strategy game on a 3D globe. Every country fights to survive, and **every day at 00:00 UTC one
country is eliminated**.

This first version contains the daily elimination event:

- a big **"NEXT COUNTRY ELIMINATION IN"** countdown with countries remaining, eliminated, in danger and
  the current leader
- a live **danger zone** and **leaderboard**
- a **country survival dashboard** (click any country): status, rank, time left, survival score and its
  breakdown, territory, active attackers and defenders, top 3 attackers, top 3 targets, and an estimated
  elimination chance
- a dramatic **elimination announcement**: the globe flies to the country, flashes, and its land sinks into
  neutral grey while its flag, final rank, score and statistics appear
- a permanent **elimination history**
- simple gameplay so the numbers are real: join a country, **attack** other countries, **defend** your
  own, and capture **neutral** land left by eliminated countries

How the score, tiebreaker, scheduling and probability model work: [docs/ELIMINATION.md](docs/ELIMINATION.md).

## Run it

Needs Node.js 22.13 or newer (it uses the built-in `node:sqlite`).

```bash
npm install
npm start            # http://localhost:3000, real 24h cycles ending at 00:00 UTC
```

### Watch an elimination happen locally

```bash
npm run dev          # cycles last 5 minutes instead of 24 hours
npm run bots         # in a second terminal: 40 test players fight through the public API
```

Development only: `bots` refuses to run with `NODE_ENV=production`, and the server refuses a cycle other
than 24 hours in production. Don't run bots against a real game, because their battles would count.

## Put it online (Cloudflare)

The same game runs on Cloudflare Workers, deployed straight from this GitHub repo:

- `cloudflare/worker.js` serves the website (`dist/`, built by `scripts/build-assets.js`) and sends
  every `/api` request to one **Durable Object**. That object owns the game database (its built-in SQLite)
  and handles requests one at a time, so there are no race conditions.
- The Durable Object's **alarm** fires at each 00:00 UTC deadline and runs the elimination. A cron trigger
  re-checks every 15 minutes as a safety net. Live updates use WebSockets.
- Nothing else needs creating: no separate database, no secrets. It fits the Workers Free plan.

One-time setup in the Cloudflare dashboard:

1. **Workers & Pages → Create → Import a repository**, connect GitHub and pick this repo.
2. Project name: `capture-the-world` (it must match `name` in `wrangler.jsonc`).
3. Build command: `npm ci`. Deploy command: `npx wrangler deploy`. Production branch: `main`.
4. Deploy. The site is live at `https://capture-the-world.<your-subdomain>.workers.dev`, and every push to
   `main` redeploys it.

Try the Cloudflare version locally with `npx wrangler dev --var CYCLE_MS:300000` (5-minute days).

### Tests

```bash
npm test
```

## Settings

| Variable | Default | |
| --- | --- | --- |
| `PORT` | 3000 | |
| `DB_PATH` | `data/game.db` | SQLite file. Keep it on persistent storage: it holds the permanent history. |
| `CYCLE_MS` | 86400000 | Dev only. Must divide 24h. |
| `ACTION_COOLDOWN_MS` | 2000 | Minimum time between one player's actions. |
| `JOIN_LIMIT_PER_MIN` | 10 | Sign-ups per IP per minute. |

## Layout

```
cloudflare/        Cloudflare Worker + Durable Object (alarm = UTC scheduler, WebSockets)
server/
  index.js        Node server: HTTP, live updates (Server-Sent Events), UTC scheduler
  api.js          game API shared by Node and Cloudflare
  elimination.js  deciding a day, exactly once
  score.js        survival score, ranking, tiebreaker
  probability.js  elimination-chance model
  game.js         join, attack, defend
  state.js        what the client sees
public/           the globe website
test/             node:test suites
scripts/bots.js   dev-only simulated players
```
