# Strategy game

A turn-based strategy game for the browser, played on a hex grid in the style of Nintendo's Wars series. Two to four armies capture cities, earn funds, build tanks, planes and ships, and fight until one army is left. An army that loses its HQ or its last unit is out.

**[Play it at strategy-game.aracon.workers.dev](https://strategy-game.aracon.workers.dev)**. It runs in the browser, with no install and no account.

![A two-player match on the Coral Strait map](docs/screenshot.png)

## What you can do

- **Play hot-seat.** Two to four people share one browser tab and pass it around. With fog of war on, a handover screen hides each army from the next player.
- **Play online.** Create a match from the Play online panel and send each player their seat link. A live match gives each turn 10 minutes by default and a by-turn match gives it 24 hours, so you can play over days; the deadline can be anything from 3 minutes to 72 hours, or none. A player who misses the deadline twice in a row forfeits. You can close the tab and come back later, since the server keeps the match.
- **Build your own maps.** The map editor at [`/editor`](https://strategy-game.aracon.workers.dev/editor) paints terrain, properties and starting units. It checks the map, shows each seat's balance figures, exports the map as JSON, and lets you play it hot-seat straight away.
- **Watch replays.** When an online match ends, its replay is at `/r/<matchId>` and on the game-over screen. Step through it command by command or turn by turn, as everyone or as one seat.

There are 18 units across land, air and sea, with fuel, ammo, supply and transports. Submarines can dive out of sight. Fog of war is optional. The optional Doctrines unit set adds five drone-era units (Recon Drone, Bomber Drone, Drone Team, Naval Drone and Jammer) and gives each seat a Conventional or Drone doctrine that limits what it can build. Four starter maps come with the game: Coral Strait and Twin Rivers for two players, Tri Valley for three, and Four Corners for four.

The game is unfinished in one important way: nobody has playtested the balance yet (see [Status](#status)). There is no computer opponent.

## How a match works

Each turn you can order every unit once and build at every Factory, Airport or Port you own. Each property you own pays 1,000 funds at the start of your turn. Infantry and Bazookas capture properties, which takes two turns at full health. Units that start your turn on a property of yours that services them are resupplied and repaired for a fee, and Supply Trucks resupply the units next to them. Damage depends on the attacker, the defender, both units' health and the terrain, plus a little luck. Direct-fire units can move and attack in the same turn and take a counterattack; artillery and other indirect units fire at range but cannot move first.

The full rules are in [`docs/specs/02-game-rules.md`](docs/specs/02-game-rules.md), and the unit, terrain and damage tables are in [`docs/specs/03-data-tables.md`](docs/specs/03-data-tables.md).

## Run it locally

You need Node.js 22.19 or later and [pnpm](https://pnpm.io).

```sh
pnpm install
pnpm dev                         # the hot-seat game and map editor, served by Vite
pnpm --filter @game/server dev   # online matches: builds the client and runs the Worker on http://localhost:8787
pnpm test                        # engine tests, and server tests inside the Workers runtime (Miniflare)
pnpm typecheck
pnpm maps --write                # regenerate maps/tri-valley.json and maps/four-corners.json from scripts/generate-maps.ts
pnpm rules --write               # regenerate the damage tables in docs/specs/data from the weapon model in scripts/generate-rules.ts
```

`pnpm dev` plays hot-seat on the maps in `maps/`. Its Vite server proxies `/api` to a running `wrangler dev`, so start the server too if you want to create online matches from it.

The server tests play scripted matches through the real Durable Object in Miniflare, including a 30-turn fog match with a reconnect after hibernation that checks every message a seat receives against the full state.

## Architecture

The game is TypeScript in a pnpm monorepo. One pure rules engine runs in both the browser and the server, and each online match lives in its own Cloudflare Durable Object. Browsers talk to their match's Durable Object over a WebSocket through the Worker.

- `packages/engine` holds the rules as pure functions over plain data. It loads `docs/specs/data/rules-v1.json`, whose damage table `scripts/generate-rules.ts` generates from a small weapon-and-armour model, and the caller passes in the luck rolls, so the same commands and rolls always produce the same game.
- `packages/protocol` holds the command and event types shared by the engine and the clients.
- `apps/web` is the Canvas client. At `/` it plays hot-seat and has a form to create an online match. At `/m/<matchId>#<seatToken>` it plays one seat of an online match. The editor is at `/editor` and replays are at `/r/<matchId>`.
- `apps/server` is the Worker and the `MatchRoom` Durable Object, with SQLite storage, hibernating WebSockets and the turn deadline on an alarm. The server validates every command, rolls the luck and records it in the match log, and sends each seat only what that seat can see. The room logic in `src/room.ts` has no Cloudflare types.

Seat links carry a random token in the URL fragment, and the room stores only its SHA-256 hash. There are no accounts.

The sprites are pixel art made from sheets that an image model generated, kept in `apps/web/art`. `uv run apps/web/art/build.py units` (or `buildings`, `terrain` or `actions`) cuts the icons out, scales them to one real pixel per art pixel, snaps them to a fixed palette and writes the sheets in `apps/web/src/assets`. The ground under them is drawn in code, in `apps/web/src/terrain.ts`.

The design documents are in [`docs/specs`](docs/specs/README.md): research on the series, the rules, the data tables, the multiplayer architecture with CPU measurements on the Cloudflare Free plan, the roadmap, and the drones and doctrines draft.

## Deploy

The game runs on the Cloudflare Workers Free plan. To deploy your own copy, log in with `pnpm --filter @game/server exec wrangler login` (or set `CLOUDFLARE_API_TOKEN`), then run `pnpm --filter @game/server run deploy`. The Worker config is in `apps/server/wrangler.jsonc`.

## Status

Milestones 1 to 6 of the [roadmap](docs/specs/05-roadmap.md) are built: the engine and land game, online matches, the full roster with logistics, fog of war, drones and doctrines, and maps with up to four players. What remains is playtesting. The unit numbers are set for the hex grid, where a given movement or range reaches half again as many tiles as on squares, but nobody has played enough matches to balance them, the drone units, or the three- and four-player maps.

## Credits and trademarks

The rules follow the structure of Advance Wars, as documented by the [Advance Wars By Web wiki](https://awbw.fandom.com/). The unit names, numbers, sprites, maps and code are this project's own.

This is a fan-made game. It is not affiliated with or endorsed by Nintendo or Intelligent Systems. Advance Wars, Famicom Wars and Game Boy Wars are trademarks of Nintendo.

## Licence

Copyright 2026 Pere Villega. Licensed under the [Apache License 2.0](LICENSE).
