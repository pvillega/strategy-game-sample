# 04 · Multiplayer architecture and hosting

One server-authoritative room per match, running as a Cloudflare Durable Object on the Workers Free plan, with the browser client served as free static assets. The rules engine is a pure TypeScript package shared by client and server, so the same server logic can run as a single Node process on a small VPS if the free plan stops fitting.

## Why the server must be authoritative

Two rules cannot be trusted to a browser: the luck roll, and fog of war. A client that holds the full state can read hidden units, and a client that rolls its own dice can choose them. So the server holds the only full copy of the state, validates every order with the engine, rolls luck, and sends each player only what that player may see.

## Components

| Component | Runs in | Responsibility |
| --- | --- | --- |
| `packages/engine` | Browser and server | Pure functions over plain data: validate an order, apply it, list legal moves and targets, compute a player's view. No network, storage, clock, or random source; the caller passes luck rolls in. |
| `packages/protocol` | Browser and server | TypeScript types for commands, events, and messages. |
| `apps/web` | Browser | Canvas hex-map renderer, input, menus, lobby pages. Uses the engine for move ranges, target lists, and damage previews only. |
| `apps/server` | Cloudflare Worker | HTTP routes to create a match and to open a WebSocket; forwards to the match's room. Serves the built web client as static assets. |
| `MatchRoom` | Durable Object, one per match | Holds the match state, validates and applies commands, persists, broadcasts, runs the turn deadline. |
| `apps/server-node` (later) | Node on a VPS | The same room logic behind a WebSocket server and a SQLite file. |

**Decision:** TypeScript throughout, one repository with workspaces. The client is plain Canvas 2D with no game framework; a tile map with a few dozen sprites does not need one.

## Identity and joining

**Decision:** no accounts in v1. A match is joined by link.

1. The host picks a map and settings and calls `POST /api/matches`.
2. The server creates the room and returns the match ID and one secret seat token per seat.
3. The host keeps seat 0's link and sends the others to friends: `/m/<matchId>#<seatToken>`. The token is in the URL fragment, so it is not sent in HTTP requests or written to request logs.
4. The browser stores the token in `localStorage` and presents it when it connects. The room stores only a SHA-256 hash of each token.

Anyone with a seat link controls that seat. There is no public match list in v1, which also means no global database.

## Protocol

JSON messages over one WebSocket per player per match.

Client to server:

```ts
type ClientMessage =
  | { t: "hello"; token: string; lastSeq: number }
  | { t: "command"; id: number; command: Command }

type Tile = { col: number; row: number } // hex tile, as defined in 02-game-rules.md

type Command =
  | { c: "order"; unit: UnitId; path: Tile[]; action: Action }
  | { c: "build"; at: Tile; type: UnitTypeId }
  | { c: "delete"; unit: UnitId }
  | { c: "endTurn" }
  | { c: "resign" }

type Action =
  | { a: "wait" } | { a: "capture" } | { a: "load" } | { a: "join" } | { a: "supply" } | { a: "dive" } | { a: "surface" }
  | { a: "attack"; target: Tile }
  | { a: "unload"; drops: { unit: UnitId; to: Tile }[] }
```

Server to client:

```ts
type ServerMessage =
  | { t: "welcome"; seat: number; seq: number | null; view: PlayerView; match: MatchInfo }
  | { t: "events"; seq: number | null; events: GameEvent[]; view: PlayerView; match: MatchInfo }
  | { t: "rejected"; id: number; reason: string }
  | { t: "presence"; connected: boolean[] }
  | { t: "error"; reason: string } // e.g. unknown match or seat token; the socket is closed

type MatchInfo = {
  type: "live" | "byTurn"
  turnSeconds: number | null // null: no deadline
  deadline: number | null    // ms since epoch, server clock
  misses: number[]           // deadlines missed in a row, per seat
  now: number                // server clock, so clients correct for skew
}
```

The types live in `packages/protocol`. `POST /api/matches` takes `{ map?, type, turnSeconds?, fog?, unitSet?, doctrines? }`, where `map` names a built-in map (Coral Strait by default; also Twin Rivers, and from milestone 6 Tri Valley for three seats and Four Corners for four; one seat token is returned per seat of the map), and returns `{ matchId, tokens }`; `GET /api/matches/<id>/stats` returns `seq` and the commands per completed turn from the log; for a fog match it refuses (400) until the match is over, since it counts each seat's orders. **Milestone 5:** `unitSet` is `"classic"` (the default) or `"doctrines"`, and with `"doctrines"` the request must also have `doctrines`, one doctrine id per seat (`"conventional"` or `"drone"`). Both go into the game settings, and every seat's view shows them. A match created without them stores the same state as before milestone 5. Drone actions add no events and no filtering: Recon Drone vision goes through `vision`, Jammers and one-way attacks through `apply`, and a seat's view of all of it through `playerView` and `eventsFor`, as for every other unit.

- `seq` counts applied commands; under fog it is `null`, because it would tell a seat how many orders the others gave. Under fog a seat is also sent nothing for another seat's command it saw nothing of (no events and an unchanged view). A client that reconnects sends its `lastSeq`; the server replies with a fresh `welcome` containing the current view. Resending missed events is unnecessary because the view is complete.
- `events` describes what the receiving player may see of a command's result: unit moved along these tiles, unit took this damage, property changed owner, turn passed. The room computes one filtered event list per seat with the engine's `eventsFor(before, after, events, seat)`.
- **Decision (milestone 2):** `events` also carries the seat's view after the command. The client takes its state from the view and uses the events for the log, banners, and later animation, so it never re-runs rules to stay in step and cannot drift from the server. Without fog the view is the full state minus other seats' submerged Submarines that none of the seat's units is next to, and events naming a unit the seat cannot see are dropped. The view is about 5 KB on Twin Rivers and 32 KB on a 40×40 map with 190 units. If that becomes too much traffic, the client can apply events and the view can be dropped from `events`.
- A `PlayerView` is the state with hidden enemy units and hidden funds removed, computed by the engine's `playerView(state, seat)`. **Milestone 4:** under fog the view also leaves out units outside the seat's vision (`vision(state, seat)`), the cargo of other seats' transports, and each property's per-seat memory; other seats' `funds` and the state's `nextUnitId` are `null`, units carry no `serial`, and a property outside vision shows its last known owner and no capture progress. Under fog an event's `moved.path` keeps only the tiles where the receiver saw the unit, `attacked.attacker` is `null` when the attacker was unseen, `turnStarted.income` is `null` for other seats, the new `ambushed { unit, by }` event reports an ambush, and `buildBlocked { at }` a build onto a hidden unit. The engine's `validate` judges orders and builds against `playerView`, fog or not. Hot-seat uses the same two functions, so it shows each player exactly what an online seat would see. Under fog, a built unit's id is random: the room draws it from the cryptographic source (`idRollsNeeded` in the engine) and logs it with the command's rolls, so replays match, and the engine keeps creation order in each unit's `serial`, which views leave out. Fog views list units by id, and events list units (`supplied`, `resupplied`) and order runs of other seats' start-of-turn `repaired` and fuel `destroyed` events by id, so no order reveals which unit was built first.
- **Milestone 6: replays.** `GET /api/matches/<id>/replay` returns `ReplayResponse`: the full start state, the whole log (command, seat, rolls, `auto`, time), and the match type. Replaying the log from the start with the engine's `apply` gives every state of the match exactly. The room stores the start state in a new `start` table at creation; for a match created before milestone 6 it rebuilds it from the map and settings, which `createGame` repeats exactly.
- **Decision: who can watch what, and when.** The replay is served only once the match is over (400 while it runs), with or without fog, to anyone who has the match id. While a match runs, the log would give a seat every other seat's orders and hidden positions (under fog everything, and without fog submerged Submarines), and there is no way to serve a partial log that hides nothing: the counts of commands alone are hidden under fog, which is why `/stats` is refused too. Once the match is over nothing is secret, so the full replay goes to everyone. The viewer (`/r/<matchId>`, or "Watch the replay" on the game-over screen, online and hot-seat) shows the whole map by default and can show any one seat's view through `playerView` and `eventsFor`, which is what that seat saw in the match. A seat that wants to look back during the match has its own log in the page. Spectating a running match, and a per-seat replay during it, are left for later.
- `eliminated` carries `capturer` for an HQ capture. Every seat receives it, fog or not.
- Chat, spectators, and draw offers are not in v1.

## Live and by-turn matches

Both match types run in the same room with the same protocol. They differ only in the turn deadline: 10 minutes by default for live, 24 hours for by turn.

- A player may close the tab at any time in either type. The room keeps the state, and the seat link reopens the match.
- `presence` tells each client who is connected, so a live match can show that the opponent has left.
- The match page shows whose turn it is and the time left, and puts "Your turn" in the page title.
- v1 does not notify a player who has the page closed. In a by-turn match they find out by opening the link. Push or email notification is listed under "Later" in `05-roadmap.md`.

## Handling a command

1. Reject it unless the socket's seat is the active seat and the match is running.
2. `engine.validate(state, seat, command)`. On failure send `rejected`.
3. Roll any luck values the command needs with the platform's cryptographic random source.
4. `engine.apply(state, command, rolls)` returns the new state and the full event list.
5. In one storage transaction, write the new state snapshot and append the command, its rolls, and `seq` to the log.
6. For each connected seat, filter the events through that seat's vision and send them.
7. On `endTurn`, set the room's alarm to the next deadline.

The log of commands and rolls replays a match exactly, which gives replays and bug reproduction without extra work. When the alarm fires and the turn has not ended, the room applies `endTurn` itself and counts the miss.

## Storage

Each room keeps its data in its own SQLite database, which is the only Durable Object storage available on the Free plan.

| Table | Contents |
| --- | --- |
| `match` | One row: map, settings, status, seat names and token hashes, deadline. |
| `snapshot` | One row: current state as JSON, and `seq`. |
| `log` | One row per applied command: `seq`, seat, command JSON, rolls, timestamp. |
| `start` | One row (milestone 6): the state the match was created with, for replays. |

A 40×40 map with 200 units is tens of kilobytes of JSON, far under the 8 MB row limit.

## Hosting on Cloudflare's free plan

Figures are from Cloudflare's Workers and Durable Objects pricing and limits pages, fetched 2026-11-20.

| Resource | Free allowance | What uses it |
| --- | --- | --- |
| Static asset requests | Free and unlimited | The web client |
| Worker requests | 100,000 per day | Creating matches, opening sockets |
| Durable Object requests | 100,000 per day; incoming WebSocket messages count 20 to 1 | Each command is 1/20 of a request |
| Durable Object duration | 13,000 GB-seconds per day; not charged while a room is idle and able to hibernate | Time spent handling commands |
| SQLite rows written | 100,000 per day | Each command |
| SQLite rows read | 5 million per day | Loading the snapshot after hibernation |
| SQLite storage | 5 GB per account, 1 GB per room | Snapshots and logs |

When a daily allowance runs out, further operations of that kind fail until 00:00 UTC. They are not billed.

**Rows written is the limit that binds.** A command writes 2 rows (snapshot and log). The `match` row is written only when it changes, which is at the end of a turn (new deadline, miss count); ending a turn also sets an alarm, so a turn costs 2 more writes. With the measured 10 commands per turn below, a turn costs about 22 writes, and the free plan covers about 4,500 turns per day across all matches (100,000 ÷ 22). The earlier assumption of 25 commands per turn gives 52 writes and about 1,900 turns.

### Measured in milestone 2

Measured 2026-11-21 in an Amp orb (4-core Intel Xeon at 2.6 GHz), not on Cloudflare.

| Measure | Twin Rivers (18×14) | 40×40, about 190 units |
| --- | --- | --- |
| CPU per command, median | 0.24 ms | 1.0 ms |
| CPU per command, 95th percentile | 0.47 ms | 3.1 ms |
| CPU per command, worst | 3.9 ms | 3.8 ms |
| CPU per command after a wake (snapshot reloaded), median / worst | 0.28 / 1.3 ms | 1.7 / 3.1 ms |
| Snapshot size | 5 KB | 32 KB |
| Rows written per command, including end-of-turn `match` updates | 2.10 | 2.00 |
| Commands per turn, average / most | 10.4 / 15 | not measured |
| Round trip of a command over `wrangler dev` (one machine), median / 95th percentile | 4.2 / 5.4 ms | not measured |

Re-measured with fog of war after milestone 4 (ab5e177), the same way and in the same kind of orb, with each seat playing from its own view. Fog off and fog on were run side by side; a range is three runs of the first 40 commands, while about 190 units are alive.

| CPU per command | Twin Rivers, fog off | Twin Rivers, fog on | Coral Strait, fog off | Coral Strait, fog on | 40×40, fog off | 40×40, fog on |
| --- | --- | --- | --- | --- | --- | --- |
| Median | 0.29 ms | 0.47 ms | 0.28 ms | 0.42 ms | 1.3–2.1 ms | 2.8–3.1 ms |
| 95th percentile | 0.79 ms | 1.04 ms | 0.47 ms | 0.71 ms | 2.2–3.6 ms | 4.0–4.8 ms |
| Worst | 4.5 ms | 4.3 ms | 3.4 ms | 1.1 ms | 2.3–7.0 ms | 4.5–5.7 ms |
| After a wake, median | 0.33 ms | 0.54 ms | 0.32 ms | 0.51 ms | 1.5–2.6 ms | 3.1–4.2 ms |

Twin Rivers ran about 550 commands per setting; the Coral Strait matches ended after 220 (fog off) and 154 (fog on) commands. A longer 400-command run on the 40×40 map, as units died off, gave a median of 0.98 ms without fog and 2.1 ms with it, and one 7.1 ms command with fog. The fog snapshot on the 40×40 map is 34 KB.

- **CPU:** the room's own code (`apps/server/src/room.ts`: parse, validate, roll, apply, serialize, write the three tables, build both seats' messages) run under Node 26's V8 with `node:sqlite` in place of Durable Object SQLite, with the same tables and statements. Every tenth command started from a fresh room that reloads the snapshot, as after hibernation. Fog of war roughly doubles the median, because every message is built from a per-seat view and filtered events. Every command measured stayed under the 10 ms Free-plan limit, but single commands reached about 7 ms on the 40×40 map: 7.0 ms without fog and 7.1 ms with it. Those outliers appear with and without fog, so they look like garbage collection or noise on the shared machine rather than fog work, but they leave less headroom than the first measurement suggested. On Cloudflare the Workers metrics showed about 0.75 ms of CPU time during the owner's first deployed playtest on 2026-11-21 (Coral Strait, an unfinished match).
- **Commands per turn:** two scripted players (greedy: capture, attack the best target, march on the HQ, build at every free Factory) played 1,252 commands over 120 turns on Twin Rivers against `wrangler dev`, each over its own WebSocket. The server's `/stats` count matched the client count. Humans plan differently from the script and maps with more Factories mean more units.
- **First finished human match** (deployed, Coral Strait, by turn with a 10-minute deadline, 2026-11-21): a test game played to check the deployment, not a normal game, so its numbers are not representative. Red won on day 22 after 89 commands; the 42 completed turns averaged 2.1 commands (at most 4), about 6 rows written per turn. The capacity estimate above keeps the scripted 10.4 as the planning figure; recount from the logs of real matches.

The WebSocket Hibernation API is required, not optional: with it, a room with idle players connected is evicted from memory and accrues no duration; without it, an open socket bills duration for as long as it is connected. At 128 MB per room the daily duration allowance is about 28 hours of rooms being awake (13,000 ÷ 0.128 GB ÷ 3,600).

If the game outgrows this, the Workers Paid plan has a minimum charge of $5 per month and raises every allowance above.

## Fallback: one small VPS

The room logic depends on three things: a socket per player, a transactional store, and a timer. On a VPS those are a Node WebSocket server, a SQLite file, and `setTimeout` reloaded from stored deadlines at startup. All matches live in one process; the static client is served by the same process or a web server in front of it, which also terminates TLS.

A turn-based game with a few commands per minute per match fits the smallest VPS tier. I did not check current VPS prices in this research.

To keep this cheap to add, `MatchRoom` talks to storage, sockets, and the alarm through three small interfaces from the first version, and contains no Cloudflare types itself.

## Alternatives

| Option | Why it lost |
| --- | --- |
| Peer-to-peer over WebRTC, no server | No authority for luck or fog, so either player can cheat. Both players must be online at once, which rules out play-by-turn over days. |
| VPS first | Costs money from day one and needs TLS, deploys, and backups set up. Kept as the fallback. |
| Build on Athena Crisis's open-source engine | Its engine is MIT, but its multiplayer server and art are not open, and its rules are its own rather than the ones specified here. |
| Trust the client and store state in a hosted database | Same cheating problem as peer-to-peer. |

## Risks

- **CPU time per command on the Free plan.** Workers Free allows 10 ms of CPU per HTTP invocation. I did not find a statement of how that applies to a Durable Object handling a WebSocket message on the Free plan. Measured locally (above): medians of 0.3 to 3 ms per command, about twice as high with fog of war, and single outliers of about 7 ms on a 40×40 map with about 190 units, with and without fog. On Cloudflare, the first deployed playtest showed about 0.75 ms in the Workers metrics, which is consistent with the local figures. If it is too slow, shrink the snapshot encoding first, then consider the $5 plan.
- **Write budget.** If real turns average far more than the 10 measured with scripted players, the daily turn capacity falls in proportion. Earliest signal: the command count logged per turn in the first playtests. Mitigation: write the snapshot only at end of turn and replay the log on wake.
- **Link sharing is the only access control.** A leaked seat link gives away the seat. Acceptable among friends; accounts are the fix when strangers play.
