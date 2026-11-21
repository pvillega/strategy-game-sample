# Strategy game

A browser strategy game in the style of Nintendo's Wars series, on a hex grid. The specs are in [`docs/specs`](docs/specs/README.md); milestones 1 to 3 of [`05-roadmap.md`](docs/specs/05-roadmap.md) are built: the full 18-unit roster with fuel, ammo, supply, transports, and submarines, played hot-seat in one browser tab or online through a Cloudflare Durable Object per match.

```sh
pnpm install
pnpm dev        # the hot-seat game on maps/coral-strait.json (land, air, sea) or maps/twin-rivers.json (land)
pnpm --filter @game/server dev   # online matches: builds the client and runs the Worker on http://localhost:8787
pnpm test       # engine tests, and server tests inside the Workers runtime (Miniflare)
pnpm typecheck
```

- `packages/engine`: the rules as pure functions over plain data. It loads `docs/specs/data/rules-v1.json`; luck rolls are passed in.
- `packages/protocol`: command and event types shared by the engine and clients.
- `apps/web`: the Canvas client. At `/` it plays hot-seat and has a form to create an online match; at `/m/<matchId>#<seatToken>` it plays one seat of an online match. With `pnpm dev` the Vite server proxies `/api` to a running `wrangler dev`.
- `apps/server`: the Worker and the `MatchRoom` Durable Object (SQLite storage, hibernating WebSockets, turn deadline by alarm). The room logic in `src/room.ts` has no Cloudflare types.

Deployed at https://strategy-game.aracon.workers.dev. To redeploy: `pnpm --filter @game/server exec wrangler login` (or set `CLOUDFLARE_API_TOKEN`), then `pnpm --filter @game/server run deploy`.
