# 02 · Game rules (v1)

These are the rules the engine implements. Their structure follows Advance Wars as documented by the AWBW wiki (see `01-research.md`), without commanders or weather, played on the six-direction grid of Game Boy Wars instead of squares. Where a rule is this project's own choice, it is marked **Decision**.

All numbers for units, terrain, and damage are this project's own and are in `03-data-tables.md` and `data/rules-v1.json`.

## Match setup

A match has a map, two to four players, and settings. Each player has a seat number, a colour, and funds. Seat order is turn order.

| Setting | Default | Options |
| --- | --- | --- |
| Funds per property per turn | 1,000 | 500 to 5,000 |
| Starting funds | 0 | 0 to 50,000 |
| Fog of war | Off | On, off |
| Luck | On | On, off |
| Unit cap per player | 50 | 10 to 100 |
| Day limit | None | None, or a day number |
| Unit set | Classic | Classic, Doctrines (milestone 5, see `06-drones-and-doctrines.md`) |
| Match type | By turn | Live, by turn |
| Turn deadline | 10 minutes for live, 24 hours for by turn | 3 minutes, 10 minutes, 24 hours, 72 hours, none |

Match type sets the default deadline and how the match is labelled. The rules and the server are the same for both: a live match is a by-turn match with a short deadline and everyone connected.

**Decision:** a player's colour (Red, Blue, Green, Yellow) is cosmetic. With the Classic unit set every player has the same units and rules, as in the games before Advance Wars. With the Doctrines unit set each seat also has a doctrine, Conventional or Drone, that decides what it can build; `06-drones-and-doctrines.md` specifies it. Doctrines are not named after real countries.

## Map

- The map is `width × height` hex tiles, from 8×8 to 40×40, laid out in straight rows. Odd-numbered rows are shifted half a tile to the right, so a tile touches up to six others: two in its own row, two in the row above, and two in the row below.
- A tile is addressed as `(col, row)`, both counted from 0 at the top left. Map files, the protocol, and the engine state all use this one form.
- The neighbours of `(col, row)` are `(col−1, row)` and `(col+1, row)`, plus four more that depend on the row:
  - even row: `(col−1, row−1)`, `(col, row−1)`, `(col−1, row+1)`, `(col, row+1)`
  - odd row: `(col, row−1)`, `(col+1, row−1)`, `(col, row+1)`, `(col+1, row+1)`
- Distance is the number of steps between two tiles. Convert each to `q = col − (row − (row mod 2)) / 2`, `r = row`; then distance is `(|dq| + |dr| + |dq + dr|) / 2`. For example `(0,0)` to `(3,4)` is 5, `(0,0)` to `(0,4)` is 4, and `(2,1)` to `(5,1)` is 3.
- Every tile has one terrain. Properties are terrain with an owner: a seat, or neutral.
- A tile holds at most one unit. Cargo inside a transport does not occupy a tile.

**Decided:** a hex grid in the Game Boy Wars layout, where units travel straight along rows and diagonally between them. The client draws tiles as hexagons with a point at the top. Game Boy Wars drew the same layout with square tiles; that is a drawing style, not a rule, and can be added later.

### Properties

| Property | Income | Builds | Repairs and resupplies | Other |
| --- | --- | --- | --- | --- |
| HQ | Yes | – | Foot, vehicle | Its owner is eliminated when it is captured |
| City | Yes | – | Foot, vehicle | |
| Factory | Yes | Foot, vehicle | Foot, vehicle | |
| Airport | Yes | Heli, plane | Heli, plane | |
| Port | Yes | Ship | Ship | |

### Map file

A map is JSON. The engine rejects a map that fails validation.

```json
{
  "name": "Twin Rivers",
  "width": 16,
  "height": 12,
  "seats": 2,
  "tiles": ["plains", "plains", "woods", "…one terrain id per tile, row by row"],
  "properties": [{ "col": 1, "row": 10, "type": "hq", "owner": 0 }, { "col": 7, "row": 5, "type": "city", "owner": null }],
  "units": [{ "col": 14, "row": 2, "type": "INF", "owner": 1 }]
}
```

Validation: every seat has exactly one HQ and at least one Factory; every property sits on its matching terrain id; every pre-deployed unit stands on terrain it can enter; no two units share a tile.

Map design guidance, from the AWBW community's practice on square maps: start two-player maps near 16×16 to 20×20 and adjust once hex maps have been played, give each seat two starting Factories, give the second seat one pre-deployed Infantry to offset first-turn advantage, and do not put neutral Factories in the contested centre.

**Decision (milestone 6):** with more seats the advantage grows down the turn order, so seat k of n seats starts with round(2k / n) pre-deployed Infantry: none for the first seat, one for the second of two, one each for the second and third of three, and one, one, and two for the second to fourth of four. The built-in maps follow this, give every seat an HQ, a City, and two Factories, have no neutral Factories, and are exactly symmetric: each seat's surroundings are a rotation or mirror image of every other seat's, so Infantry walking costs from each HQ to every neutral property and to the other HQs are the same lists for every seat (checked by an engine test). Whether that is balanced in play needs playtests; see `05-roadmap.md`.

## Turn structure

A day is one turn per surviving seat, in seat order. Day 1 starts with seat 0.

At the start of a player's turn, in this order:

1. **Income.** Add `fundsPerProperty × (owned HQ, City, Factory, Airport, Port count)` to the player's funds.
2. **Resupply.** Each of the player's units standing on an owned property that services its class gets full fuel and ammo. So does each unit adjacent to one of the player's Supply Trucks, and each Heli carried by one of the player's Cruisers.
3. **Repair.** Each unit resupplied by a property in step 2 regains up to 20 HP, capped at 100. The cost is 10% of the unit's price for each point its shown HP rises, so topping up a unit that already shows 10 is free. If the player cannot pay, try a 10 HP repair on the same terms; if that is also unaffordable, do not repair. Units are processed in the order they were created.
4. **Fuel upkeep.** Each air and sea unit not resupplied by a property in step 2 loses its fuel-per-day amount (the submerged amount for a submerged Submarine), to a minimum of 0. A unit left at 0 fuel is destroyed, along with any cargo.
5. **Ready.** All the player's units become ready.

During the turn the player may, in any order, give each ready unit one order and build at each owned production property. The turn ends when the player ends it or the deadline passes.

## Units

- A unit has HP from 1 to 100. **Shown HP** is `ceil(HP / 10)`, from 1 to 10. Shown HP is what the player sees and what combat, capture, and repair costs use.
- A unit has current fuel, current ammo, and a ready flag. Capture progress is stored on the property, not on the unit.
- A unit that has acted is exhausted until its owner's next turn.

### Building

At an owned Factory, Airport, or Port with no unit on it, the player may buy one unit of a class that property builds. The price is deducted, and the unit appears on the property, exhausted, with full HP, fuel, and ammo. Building is refused when the player is at the unit cap or cannot pay.

### Orders

An order is a move followed by one action. The move may be zero tiles.

| Action | Who | Effect |
| --- | --- | --- |
| Wait | Any | Nothing more. |
| Attack | Armed units | Fight one enemy unit in range. Indirect units may attack only after a zero-tile move. |
| Capture | Foot units on a property they do not own | Reduce its capture points. |
| Load | A unit ending on a friendly transport that can carry it and has room | The unit enters the transport. |
| Unload | A transport with cargo | Drop one or more cargo units on adjacent tiles. |
| Join | A unit ending on a friendly unit of the same type whose shown HP is under 10 | Merge the two. |
| Supply | Supply Truck | Refill fuel and ammo of all adjacent friendly units. |
| Dive / Surface | Submarine | Toggle submerged. |

Two orders do not move: **Delete** removes one of your own ready units with no refund, and **Build** is described above.

### Movement

- A unit has movement points (MP). Entering a tile costs the terrain's cost for the unit's move type; a tile with no cost for that type cannot be entered.
- The path is a sequence of adjacent tiles. Its total cost may not exceed the unit's MP or its current fuel. The unit spends 1 fuel per MP spent.
- A unit may pass through tiles holding friendly units and may not enter tiles holding enemy units.
- A unit may end only on an empty tile, except to Load or Join.
- The client sends the full path. The server validates the path it is given and does not substitute a shorter one.

### Transports

- Supply Truck and Transport Heli carry 1 foot unit. Landing Ship carries 2 foot or vehicle units. Cruiser carries 2 Helis.
- Loading exhausts the loaded unit. Cargo cannot act, be attacked, or be seen while carried. If the transport is destroyed, so is its cargo.
- **Decision:** Unload is the transport's action. After its move, the transport drops any number of its cargo units, each onto a different adjacent empty tile that the cargo unit can enter. The transport must itself stand on a tile the cargo unit could stand on, so a Landing Ship unloads only from a Shoal or Port. Dropped units are exhausted. (AWBW instead makes loading and unloading free for the transport; the simpler rule avoids its chained-boost quirks.)

### Join

The moving unit merges into the stationary one. HP, fuel, and ammo add up and are capped at the unit's maximum. Each 10 HP over 100 is refunded at 10% of the unit's price. The merged unit is exhausted. A join onto a capturing unit keeps the capture progress. Two transports join only if both are empty.

### Submarine

A submerged Submarine burns 4 fuel per day instead of 1, can be seen only by enemy units adjacent to it (with or without fog), and can be attacked only by Cruisers and Submarines. It attacks normally.

## Combat

### Who can attack whom

The attacker needs a base damage value against the defender's type with a usable weapon (see "Weapon choice" in `03-data-tables.md`), the defender within range by hex distance, and, under fog, the defender visible. Direct units have range 1. Indirect units have a minimum and maximum range and cannot hit adjacent units.

### Damage

```text
damage = floor( (base × attack / 100 + luck) × attackerShownHP / 10 × (200 − defense − stars × defenderShownHP) / 100 )
```

- `base` is the table value for the weapon used.
- `attack` and `defense` are 100 in v1. They exist so commanders or map effects can change them later.
- `luck` is a whole number from 0 to 9, each equally likely, rolled by the server per attack. With luck off it is 0.
- `stars` is the defense stars of the defender's terrain, or 0 if the defender is a Heli or Plane.
- Damage below 0 is 0. The defender's HP drops by `damage`; at 0 or less it is destroyed.

With `attack` and `defense` at 100 this is the integer expression `(base + luck) × attackerShownHP × (100 − stars × defenderShownHP) // 1000`. The engine computes it in integers.

**Decision:** AWBW rounds the result up to the nearest 0.05 before rounding down. v1 only rounds down. The difference is at most 1 HP in rare cases and not worth the extra rule.

### Counterattack

After the attack resolves, the defender fires back with the same formula, roles swapped and its own luck roll, if all of these hold:

- the attack came from distance 1,
- the defender survived,
- the defender is a direct unit,
- the defender has a base damage value and usable weapon against the attacker.

The counterattack uses the defender's reduced HP. Each primary-weapon shot, attack or counter, spends 1 ammo. Attacking exhausts the attacker.

## Capture

- Every property has 20 capture points.
- A Capture action subtracts the unit's shown HP. At 0 or below the property changes to the capturing player and its points return to 20.
- The points return to 20 if the capturing unit moves off the property or is destroyed. They are kept if the unit stays and does something else, or is joined.

## Fog of war

When fog is on, each player sees a tile's unit only if the tile is visible to them.

- A unit reveals every tile within its vision range by hex distance. A foot unit on a Mountain sees 3 further.
- An owned property reveals its own tile.
- A ground or sea unit on Woods or Reef is visible only to a player with a unit adjacent to it. Air units are never hidden this way.
- A submerged Submarine follows its own rule above.
- Terrain and the last known owner of each property are always shown. Ownership changes outside vision are not revealed until the property is seen.
- **Ambush.** If a move path enters a tile holding an enemy unit the mover could not see, the unit stops on the last tile before it and is exhausted with no action. That tile is always empty: a friendly unit on it would be adjacent to the enemy and so would see it.
- Under fog, other players' funds, income, and unit counts are hidden, and so is the cargo of their transports. Units built under fog get random ids, so a seen unit's id does not tell how many units have been built, and units are listed by id, so their order does not tell which was built first.

**Decision:** the server judges every order and build against what its player sees, so a refusal never reveals a hidden unit: under fog any unit out of sight, and with or without fog a submerged Submarine. Attack targets are judged on what the player sees before the move, so a unit cannot move next to a hidden unit and attack it in the same order. A path into a hidden unit is accepted and ends in an ambush, which therefore also applies to submerged Submarines with fog off. A build onto a property holding a hidden unit builds nothing and costs nothing, and only the builder and that unit's owner are told. An Unload drop onto a tile that turns out to hold a hidden enemy is skipped and that unit stays aboard. Another player's move is shown only on the tiles where it was seen, an attack by an unseen unit on a seen one is reported without naming the attacker, and capture progress is shown only on properties in vision.

With fog off, everything except submerged Submarines is visible to everyone.

## Winning and losing

A player is eliminated when:

- **HQ capture.** An enemy captures their HQ. Their units are removed, all their properties pass to the capturer, and the HQ becomes a City.
- **Rout.** Their last unit is destroyed or deleted. This applies only once they have had at least one unit. Their properties become neutral and their HQ becomes a neutral City.
- **Resignation or forfeit.** They resign, or miss the turn deadline twice in a row. Treated as a rout.

With three or four players (**Decision**, milestone 6):

- An eliminated seat takes no more turns: play passes to the next surviving seat in seat order, and a new day starts each time play passes seat 0, whether or not seat 0 survives. Fuel upkeep that routs a seat at the start of its turn passes its turn too.
- When an HQ capture hands properties to the capturer, a third seat's unit capturing one of them keeps its progress; the capturer's own unit on one has nothing left to capture, so its progress resets.
- An elimination is public. Under fog every seat is told of it (the `eliminated` event, with the capturer for an HQ capture), and every seat's last known owner of the eliminated seat's properties becomes the new owner, in sight or not. The capture itself, and the units removed, are shown only to seats that saw them.
- The deadline counts misses per seat. A forfeit eliminates only the seat that missed; the match goes on while two or more seats remain, and the next seat gets a fresh deadline.

The last player standing wins. If a day limit is set and reached, the player with the most properties wins, and a tie for most is a draw.

When the turn deadline passes, the server ends the turn for the player; the first miss costs nothing else.

## What the hex grid changes

A hex radius reaches half again as many tiles as the same radius on a square grid, so a hex radius about 0.8 times as long reaches as many tiles as the square one. The unit table in `03-data-tables.md` is set with this in mind: the fastest ground unit moves 6, long ranges stop at 4 or 5, and most units see 2 to 4 tiles. Costs, HP, damage, terrain costs, fuel, and ammo do not depend on the grid.

| Reach, not counting the unit's own tile | Square grid | Hex grid |
| --- | ---: | ---: |
| Adjacent tiles | 4 | 6 |
| Move 3 over cost-1 terrain | 24 | 36 |
| Move 5 over cost-1 terrain | 60 | 90 |
| Range 2–3 (Artillery) | 20 | 30 |
| Range 3–4 (Rocket Launcher, SAM Launcher) | 28 | 42 |
| Range 2–5 (Battleship) | 56 | 84 |
| Vision 4 (Scout) | 40 | 60 |

What to expect in play:

- A unit can be attacked from six sides instead of four, so concentrated attacks destroy units faster.
- Every tile has six ways in, so one unit or a short line of units blocks less, and flanking is easier.
- Indirect units and fog-of-war scouts cover more ground per point of range or vision than on squares.

**Decision:** v1 sets move, range, and vision short for the hex grid before any playtest. The first numbers to revisit after playtests are indirect ranges and vision.

## Left out of v1

These exist in the source games and are deliberately absent: commanders and their powers, weather, teams and alliances, unit experience and ranks, the materials resource and construction units of Game Boy Wars 3, missile silos, communication towers, labs, pipes, and the units added after the first Advance Wars. The formula's `attack` and `defense` terms and the data-driven tables are the hooks for adding them.
