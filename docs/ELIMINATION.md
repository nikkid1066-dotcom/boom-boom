# The 24-hour country elimination

One country is eliminated every day at **00:00 UTC**. This document is the reference for how the
server decides who falls, and how the "elimination chance" estimate is calculated.

## The cycle

- Day *d* runs from `epoch + (d-1)·24h` to `epoch + d·24h`, where `epoch` is the UTC midnight on which
  the world was created. Every cycle therefore ends at exactly 00:00 UTC.
- The server schedules the decision itself. On Cloudflare a Durable Object alarm fires at the boundary
  (plus a 15-minute cron safety net); on the Node server it's a `setTimeout` plus a 15-second safety check. The browser only displays the countdown the server sends it.
- Battle statistics count only for the cycle they happened in. Territory carries over.

## Survival score (0–100)

All inputs are recorded game data: tile ownership, resolved battles and player actions.

| Factor | Weight | Formula |
| --- | --- | --- |
| Territory | 40% | `clamp(tiles held / starting tiles, 0, 2) / 2` |
| Defence | 25% | `(defences held + 1) / (attacks received + 2)` |
| Participation | 20% | `ln(1 + players who acted for it today) / ln(1 + most players of any surviving country)` |
| Battle performance | 15% | `(attack wins + defences held + 1) / (attacks made + attacks received + 2)` |

The `+1 / +2` terms keep a country that has fought once from scoring 0% or 100%. Scores are stored as
integer hundredths of a point so comparisons are exact.

**Fairness.** Every country starts with the same 10 tiles regardless of its real-world size, battle
stats reset every day, and a player's actions are rate-limited (one action per 2 seconds).

## Who is eliminated

At the deadline the surviving countries are ranked, and the last one is eliminated.
Ties are broken in this fixed order:

1. lower survival score falls first
2. then fewer tiles held
3. then fewer distinct players who acted today
4. then fewer successful defences today
5. then ISO 3166 alpha-2 code, alphabetical: the earlier code falls (e.g. `AE` before `BF`)

**Countries in danger** are the bottom 5 of the current ranking.

**No data, no elimination.** If not a single player action was recorded during a cycle (for example the
server was offline all day), the day is recorded as `no_contest` and nobody is eliminated, because there is
no real data to judge by.

When only one country is left it is crowned champion and eliminations stop.

## Exactly once

- On Cloudflare one Durable Object handles every request in order, and each decision is a single storage
  transaction. On the Node server the decision runs in a `BEGIN IMMEDIATE` SQLite transaction, and `eliminations.day` is the primary key.
  A second attempt for the same day, from the same or another process, finds the row and does nothing.
- Every player action first settles any finished cycle, then checks inside its own transaction that the
  previous day has been decided. An attack that arrives one millisecond after midnight can never land
  before the elimination.
- If the server was down at midnight, it decides each missed day once, in order, when it comes back.
- `test/race.test.js` starts 8 processes that all try to decide the same days at the same instant and
  checks that each day is decided exactly once.

## After elimination

- The country's status becomes `eliminated`. It can't attack and can't be attacked.
- Every tile it held becomes neutral (defence 8). Any surviving country can capture neutral tiles.
- Its players can join a surviving country. Players of a surviving country can't switch sides.
- The record is kept permanently: day, final score, final rank, territory %, number of distinct players
  who ever reinforced it, its top 3 attackers by successful attacks, and the full standings used.

## Elimination chance (an estimate)

The dashboard shows each country's chance of being eliminated at the next deadline. It is labelled as an
estimate because it is one: it assumes scores keep moving the way they recently have.

1. Every 5 minutes the server stores each surviving country's score.
2. **Volatility.** From the last 48 hours of snapshots it takes every pair about 1 hour apart within the
   same cycle and measures the standard deviation of the hourly score change, `σ₁ₕ`.
   `σ₂₄ = σ₁ₕ · √24`, clamped to 2–30 points. With fewer than 30 measured pairs it uses 8 points.
3. **Simulation.** With `t` = time left, each country's final score is modelled as
   `current score + Normal(0, (σ₂₄ · √(t / 24h))²)`. The server runs 4,000 simulated endings.
4. A country's elimination chance is the share of simulations in which it finishes last.

Close to the deadline `t` shrinks, so the estimate converges on the real outcome.
