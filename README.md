# Strategy game

A browser strategy game in the style of Nintendo's Wars series, on a hex grid. The specs are in [`docs/specs`](docs/specs/README.md); milestones 1 to 6 of [`05-roadmap.md`](docs/specs/05-roadmap.md) are built: the full roster with fuel, ammo, supply, transports, submarines, fog of war, drones and doctrines, for two to four players, played hot-seat in one browser tab or online through a Cloudflare Durable Object per match, with a map editor at `/editor` and replays of finished matches at `/r/<matchId>`.

```sh
pnpm install
pnpm dev        # the hot-seat game on the maps in maps/: Coral Strait, Twin Rivers (2 seats), Tri Valley (3), Four Corners (4)
pnpm --filter @game/server dev   # online matches: builds the client and runs the Worker on http://localhost:8787
pnpm test       # engine tests, and server tests inside the Workers runtime (Miniflare)
pnpm typecheck
pnpm maps --write   # regenerate maps/tri-valley.json and maps/four-corners.json from scripts/generate-maps.ts
```

- `packages/engine`: the rules as pure functions over plain data. It loads `docs/specs/data/rules-v1.json`; luck rolls are passed in.
- `packages/protocol`: command and event types shared by the engine and clients.
- `apps/web`: the Canvas client. At `/` it plays hot-seat and has a form to create an online match; at `/m/<matchId>#<seatToken>` it plays one seat of an online match. With `pnpm dev` the Vite server proxies `/api` to a running `wrangler dev`. Its pixel-art unit, building, terrain, and order sprites are built from generated sprite sheets by `uv run apps/web/art/build.py units` (or `buildings`, `terrain`, or `actions`); the ground under them is computed in `src/terrain.ts`.
- `apps/server`: the Worker and the `MatchRoom` Durable Object (SQLite storage, hibernating WebSockets, turn deadline by alarm). The room logic in `src/room.ts` has no Cloudflare types.

Deployed at https://strategy-game.aracon.workers.dev. To redeploy: `pnpm --filter @game/server exec wrangler login` (or set `CLOUDFLARE_API_TOKEN`), then `pnpm --filter @game/server run deploy`.
