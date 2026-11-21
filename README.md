# Strategy game

A browser strategy game in the style of Nintendo's Wars series, on a hex grid. The specs are in [`docs/specs`](docs/specs/README.md); milestone 1 of [`05-roadmap.md`](docs/specs/05-roadmap.md) is built: the land game for two players taking turns in one browser tab.

```sh
pnpm install
pnpm dev        # the hot-seat game on the built-in map, maps/twin-rivers.json
pnpm test       # engine tests, including the worked examples from the specs
pnpm typecheck
```

- `packages/engine`: the rules as pure functions over plain data. It loads `docs/specs/data/rules-v1.json`; luck rolls are passed in.
- `packages/protocol`: command and event types shared by the engine and clients.
- `apps/web`: the Canvas client.
