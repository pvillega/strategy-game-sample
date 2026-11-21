# Strategy game

A browser strategy game in the style of Nintendo's Wars series, on a hex grid. The specs are in [`docs/specs`](docs/specs/README.md); milestones 1 and 3 of [`05-roadmap.md`](docs/specs/05-roadmap.md) are built: the full 18-unit roster with fuel, ammo, supply, transports, and submarines, for two players taking turns in one browser tab.

```sh
pnpm install
pnpm dev        # the hot-seat game on maps/coral-strait.json (land, air, sea) or maps/twin-rivers.json (land)
pnpm test       # engine tests, including the worked examples from the specs
pnpm typecheck
```

- `packages/engine`: the rules as pure functions over plain data. It loads `docs/specs/data/rules-v1.json`; luck rolls are passed in.
- `packages/protocol`: command and event types shared by the engine and clients.
- `apps/web`: the Canvas client.
