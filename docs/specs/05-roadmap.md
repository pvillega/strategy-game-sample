# 05 · Roadmap

Six milestones, each ending in something playable. The order puts a complete land-only game in the browser first, then puts it online, then widens the rules.

## Milestone 1: engine and land game, hot-seat

Two players on one browser take turns on one built-in map.

- [x] Repository with `packages/engine`, `packages/protocol`, `apps/web`
- [x] Engine loads `docs/specs/data/rules-v1.json` and a map file, and validates the map
- [x] Hex grid module: neighbours, distance, and pointer-to-tile picking for the row-shifted layout
- [x] Turn structure: income, repair, ready, end turn
- [x] Land units only: INF, BZK, SCT, LTK, HTK, ART, RKT, FLK
- [x] Move with path costs, Wait, Attack with counterattack, Capture, Join, Build at Factories
- [x] HQ capture and rout end the match
- [x] Canvas map with placeholder sprites, move range and target highlights, damage preview, unit and terrain info panel

Done means: the six worked examples in `03-data-tables.md` and the three distance examples in `02-game-rules.md` pass as engine tests, and a full match can be played to an HQ capture in one browser tab.

## Milestone 2: online matches

- [x] `apps/server` Worker and `MatchRoom` Durable Object with SQLite storage and hibernating WebSockets
- [x] Create match, seat links, connect, reconnect
- [x] Commands validated and applied on the server; clients render from events
- [x] Server-rolled luck recorded in the log
- [x] Turn deadline by alarm, auto end turn, forfeit after two misses
- [x] Live and by-turn match types, whose-turn and time-left display, "Your turn" in the page title
- [x] Deployed to Cloudflare on the Free plan (https://strategy-game.aracon.workers.dev)

Done means: two people on different networks finish a match, including one of them closing the tab and coming back the next day. CPU time per command and commands per turn are measured and written into `04-multiplayer-architecture.md`.

**Status: done** (2026-11-21, the owner's call). The measurements are in `04-multiplayer-architecture.md`, including CPU time on Cloudflare. The owner played and finished test matches on the deployed site; the full cross-network match resumed the next day was not run, and the owner accepted the milestone without it. Closing and reopening a seat, reconnecting after hibernation and a server restart, and finishing a match are covered by the server tests and browser checks.

## Milestone 3: full roster and logistics

- [x] Fuel and ammo, daily fuel upkeep, crashes at zero fuel
- [x] Supply Truck, resupply on properties
- [x] Transports: load, unload, cargo lost with the transport
- [x] Air units and Airports; sea units, Ports, Shoals, Reefs; Submarine dive and surface
- [x] SAM Launcher, Gunship, Fighter, Bomber, Cruiser, Battleship, Landing Ship, Transport Heli
- [ ] Review move, range, and vision numbers against playtests on the hex grid, and update `data/rules-v1.json`

Done means: all 18 units are buildable and every row of the damage table is reachable in play.

## Milestone 4: fog of war

- [x] Vision in the engine, including Woods, Reefs, Mountains
- [x] Per-seat views and per-seat event filtering in the room
- [x] Ambush on hidden units
- [x] Hidden funds and counts
- [x] Fog as a match setting (hot-seat and online), fogged tiles drawn darker, and a handover screen between hot-seat turns

Done means: a test client that logs every message it receives never sees an enemy unit outside its vision across a recorded match. `apps/server/test/fog.test.ts` plays a scripted 30-turn fog match in Miniflare, with a reconnect after hibernation, and checks every message against the full state replayed from the room's log.

## Milestone 5: drones and doctrines

Specified in `06-drones-and-doctrines.md`. It comes after fog of war because the Recon Drone and Jammer matter mostly under fog.

- [x] Engine merges `data/drones-v1-draft.json` over the base rules
- [x] Recon Drone, Bomber Drone, Drone Team, Naval Drone, Jammer
- [x] One-way attack, jamming, drone-class servicing, and the rule that drones may not end on another player's property
- [x] Unit set setting, a doctrine per seat chosen by the host at match creation, build menu limited by doctrine
- [ ] Playtest mirror matches, then Conventional against Drone, and record the tuning in the data file

Done means: the worked examples in `06-drones-and-doctrines.md` pass as engine tests, and two people have finished a Conventional-against-Drone match on a fog map.

## Milestone 6: maps and more players

- [x] Map editor in the browser with validation and export (`/editor`): paints terrain, properties, and units, validates with the engine's `validateMap`, shows each seat's balance figures (`mapStats`), and exports in the format of the files in `maps/` (`formatMap`); a valid map can be played hot-seat
- [x] Three- and four-player maps and elimination rules: turn order passes over eliminated seats, per-seat views and fog with up to four seats, and the deadline forfeits one seat without ending the match (rules in `02-game-rules.md`)
- [x] Starter maps with first-turn-advantage counters: Twin Rivers and Coral Strait (two seats), Tri Valley (three seats, 22×21, 120° rotation), Four Corners (four seats, 25×19, mirrored both ways)
- [x] Replay viewer from the command log (`/r/<matchId>` and the game-over screen), as everyone or as one seat; served only once the match is over (`04-multiplayer-architecture.md`)
- [ ] Playtest the starter maps, above all the three- and four-player ones, and tune the compensation Infantry and property placement

Checked statically, not in play: every starter map is exactly symmetric for its seats, every seat starts with an HQ, a City, and two Factories, no map has a neutral Factory, and Infantry walking costs from each HQ to each neutral property and to the other HQs are the same for every seat. Tri Valley: 25 neutral properties (22 Cities, 3 Airports), 11 of them within 9 movement (three Infantry turns) of each HQ, nearest at 2, 4, 4, 6, 6; each HQ is 16 from both others. Four Corners: 40 neutral properties (36 Cities, 4 Airports), 15 within 9 of each HQ, nearest at 2, 3, 4, 4, 5; HQs are 12, 16, and 22 from the other three, so each seat has a near and a far neighbour. Whether round(2k / n) Infantry is the right counter, and whether the centre of Four Corners decides too much, needs human playtests.

## Later, unordered

Commanders with passive bonuses and powers, weather, teams, an AI opponent, accounts with a public lobby and rankings, turn notifications by push or email, original art and sound, a square-tile drawing style like Game Boy Wars.
