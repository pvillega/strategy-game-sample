# Strategy game specs

The game you remember is Nintendo's Wars series: Famicom Wars, the Game Boy Wars games, and Advance Wars. These specs describe a browser game with the same core rules and online multiplayer, hosted free on Cloudflare, with a small VPS as the fallback.

All five questions below are settled: hex grid, live and by-turn matches, join by link, generic theme, and drones with doctrines as milestone 5. The specs are ready to implement from, starting with milestone 1 in `05-roadmap.md`.

## What we are building

- **Rules:** Advance Wars without commanders or weather, on the six-direction grid of Game Boy Wars. Capture properties with foot soldiers, earn 1,000 funds per property per turn, build at Factories, Airports, and Ports, win by capturing the enemy HQ or destroying every enemy unit.
- **Content:** 18 units (10 land, 4 air, 4 sea), 9 terrain types, 5 property types, two to four players, optional fog of war.
- **Drones, in milestone 5:** five more units (Recon Drone, Bomber Drone, Drone Team, Naval Drone, Jammer) and an optional choice between a Conventional and a Drone doctrine. Draft numbers, off by default.
- **Multiplayer:** one authoritative server room per match. Players join by link, with no accounts. Live matches (10 minutes per turn by default) and by-turn matches (24 hours per turn) use the same server and rules.
- **Hosting:** Cloudflare Workers Free plan, about 1,960 turns per day across all matches under the assumptions in `04-multiplayer-architecture.md`.

## The documents

| File | Contents |
| --- | --- |
| `01-research.md` | The Wars series game by game, the rules they share, map balance, and the imitators. |
| `02-game-rules.md` | The v1 rules: map, turn order, orders, combat formula, capture, fog, winning. |
| `03-data-tables.md` | Unit stats, terrain costs, the damage table, and worked combat examples. |
| `data/rules-v1.json` | The same tables for the engine to load. |
| `04-multiplayer-architecture.md` | Components, protocol, storage, free-plan limits, VPS fallback, risks. |
| `05-roadmap.md` | Six milestones with what done means for each. |
| `06-drones-and-doctrines.md` | Draft: what the war in Ukraine shows about drones, five drone-era units, three new rules, and two doctrines. |
| `data/drones-v1-draft.json` | The drone units, their damage values, and the doctrine rosters, merged over the base rules. |

## Decisions I made for you

Say so if you disagree with any of these; each is cheap to change now and expensive later.

1. **Hex grid in the Game Boy Wars layout.** Decided by you. Rows run straight and alternate rows are shifted half a tile, so units move in six directions. Tiles are drawn as hexagons; Game Boy Wars drew the same layout with square tiles.
2. **Advance Wars numbers as the starting balance.** Unit costs, movement, and the damage table are the Advance Wars values as recorded by the Advance Wars By Web wiki. They are known to play well. They are also another game's tuning, made for squares: on hexes the same move, range, and vision numbers reach 50% more tiles. v1 keeps them unchanged and tunes after playtests.
3. **Our own unit names and no borrowed art.** Units are renamed (Bazooka, Scout, Light Tank, Flak Tank, and so on) and the roadmap assumes placeholder sprites until original art exists.
4. **Colour is cosmetic; doctrine is optional.** By default all armies are identical, as in every Wars game before Advance Wars. From milestone 5 a match can instead give each seat a doctrine that changes what it builds.
5. **No commanders, weather, or teams in v1.** Each was added to a game that already worked. The formula and data leave room for them.
6. **TypeScript everywhere, plain Canvas client, Cloudflare Durable Objects server, no accounts.** Details and the alternatives that lost are in `04-multiplayer-architecture.md`.
7. **Doctrines, not countries.** Agreed by you. You suggested a faction could be Ukraine. I specified a fictional "Drone doctrine" instead: you chose a generic theme, both real armies field drones at scale, and the war is ongoing. The gameplay you described is unchanged by the label.

## Questions for you

1. **Square or hex?** Decided: hex.
2. **Live or correspondence play first?** Decided: both. One per-turn deadline setting covers them: 10 minutes by default for live, 24 hours for by turn.
3. **Is join-by-link enough to start?** Decided: yes. No accounts or public lobby.
4. **Theme.** Decided: generic modern military.
5. **Build drones and doctrines as milestone 5?** Decided: yes, as drafted in `06-drones-and-doctrines.md`, after the base game and fog of war work. Giving every player the drone units with no doctrines stays as the fallback if the mixed matchup cannot be balanced.

## Risks

- **Similarity to Advance Wars.** The rules and numbers are copied closely. Game rules are generally treated differently from names and artwork, which is why those are our own, but this is not legal advice. Earliest signal: before any public release, decide whether to retune the tables.
- **Hex balance.** Units reach further and can be attacked from six sides, so indirect units and concentrated attacks may be too strong with the source numbers. Earliest signal: the hot-seat playtests in milestone 1.
- **Doctrine balance.** The drone numbers are derived from base units and have never been played, and the Drone doctrine looks too weak as drafted. Earliest signal: the mixed-doctrine playtests in milestone 5.
- **Cloudflare free-plan CPU limit for match rooms** is unverified. Earliest signal: the measurement in milestone 2.
- **Game Boy Wars details are thin.** I found no unit stats for Game Boy Wars 1, Turbo, or 2, so nothing here reproduces them specifically.

## Out of scope

An AI opponent, a single-player campaign, accounts, rankings, turn notifications for players who have the page closed, mobile apps, and art and sound direction.
