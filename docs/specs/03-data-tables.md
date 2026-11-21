# 03 · Data tables

These are the v1 numbers for units, terrain, and damage. `data/rules-v1.json` holds the same data in machine-readable form. The engine loads that file, so it is the source of truth; this page is a rendering of it and must be updated whenever the JSON changes.

The numbers are the Advance Wars values as recorded in the Advance Wars By Web (AWBW) wiki data modules `Module:UnitStat/data`, `Module:TileStat/data`, and `Module:UnitDmg/data`, fetched on 2026-11-20. The unit names, IDs, classes, and cargo rules are this project's own. Treat the numbers as a known-playable starting balance to retune, not as final.

## Units

The roster is the 18 unit types of the first Advance Wars. Units introduced by later games (Neotank, Mega Tank, Piperunner, Stealth, Black Boat, Black Bomb, Carrier) are left out of v1.

| ID | Unit | Built at | Cost | Move | Move type | Vision | Range | Ammo | Fuel | Fuel/day | Carries |
| --- | --- | --- | ---: | ---: | --- | ---: | --- | --- | ---: | --- | --- |
| INF | Infantry | Factory | 1000 | 3 | foot | 2 | 1 | ∞ | 99 | 0 | – |
| BZK | Bazooka | Factory | 3000 | 2 | boots | 2 | 1 | 3 | 70 | 0 | – |
| SCT | Scout | Factory | 4000 | 8 | tires | 5 | 1 | ∞ | 80 | 0 | – |
| SUP | Supply Truck | Factory | 5000 | 6 | treads | 1 | – | – | 60 | 0 | 1 × foot |
| LTK | Light Tank | Factory | 7000 | 6 | treads | 3 | 1 | 9 | 70 | 0 | – |
| HTK | Heavy Tank | Factory | 16000 | 5 | treads | 1 | 1 | 8 | 50 | 0 | – |
| ART | Artillery | Factory | 6000 | 5 | treads | 1 | 2–3 | 9 | 50 | 0 | – |
| RKT | Rocket Launcher | Factory | 15000 | 5 | tires | 1 | 3–5 | 6 | 50 | 0 | – |
| FLK | Flak Tank | Factory | 8000 | 6 | treads | 2 | 1 | 9 | 60 | 0 | – |
| SAM | SAM Launcher | Factory | 12000 | 4 | tires | 5 | 3–5 | 6 | 50 | 0 | – |
| THL | Transport Heli | Airport | 5000 | 6 | air | 2 | – | – | 99 | 2 | 1 × foot |
| GUN | Gunship | Airport | 9000 | 6 | air | 3 | 1 | 6 | 99 | 2 | – |
| FTR | Fighter | Airport | 20000 | 9 | air | 2 | 1 | 9 | 99 | 5 | – |
| BMR | Bomber | Airport | 22000 | 7 | air | 2 | 1 | 9 | 99 | 5 | – |
| LSH | Landing Ship | Port | 12000 | 6 | lander | 1 | – | – | 99 | 1 | 2 × foot or vehicle |
| CRU | Cruiser | Port | 18000 | 6 | sea | 3 | 1 | 9 | 99 | 1 | 2 × heli |
| SUB | Submarine | Port | 20000 | 5 | sea | 5 | 1 | 6 | 60 | 1 (5 submerged) | – |
| BSH | Battleship | Port | 28000 | 5 | sea | 2 | 2–6 | 9 | 99 | 1 | – |

- **Classes.** Foot: INF, BZK. Vehicle: SCT, SUP, LTK, HTK, ART, RKT, FLK, SAM. Heli: THL, GUN. Plane: FTR, BMR. Ship: LSH, CRU, SUB, BSH.
- **Move, Range, Vision.** All three count hex tiles. The source game counted squares, so each number reaches 50% more tiles here; see "What the hex grid changes" in `02-game-rules.md`.
- **Range.** A range of 1 is a direct unit: it may move and then attack, and it counterattacks. A range such as 2–3 is an indirect unit: it attacks only if it has not moved this turn, and it never counterattacks. "–" means unarmed.
- **Ammo.** Ammo counts shots of the primary weapon. "∞" means the unit's only weapon never runs out.
- **Fuel/day.** Fuel burned at the start of the owner's turn, on top of 1 fuel per movement point spent. Only air and sea units pay it, and not on a turn they start on their owner's Airport or Port.
- **Capture.** Only foot units (INF, BZK) capture properties.

## Terrain

Each cell is the movement points one tile costs for that move type; "–" means impassable. Defense stars feed the combat formula in `02-game-rules.md`. Air units pay 1 everywhere and never get defense stars.

| Terrain | Defense stars | Foot | Boots | Treads | Tires | Sea | Lander | Air |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Plains | 1 | 1 | 1 | 1 | 2 | – | – | 1 |
| Road | 0 | 1 | 1 | 1 | 1 | – | – | 1 |
| Woods | 2 | 1 | 1 | 2 | 3 | – | – | 1 |
| Mountain | 4 | 2 | 1 | – | – | – | – | 1 |
| River | 0 | 2 | 1 | – | – | – | – | 1 |
| Shoal | 0 | 1 | 1 | 1 | 1 | – | 1 | 1 |
| Sea | 0 | – | – | – | – | 1 | 1 | 1 |
| Reef | 1 | – | – | – | – | 2 | 2 | 1 |
| City | 3 | 1 | 1 | 1 | 1 | – | – | 1 |
| Factory | 3 | 1 | 1 | 1 | 1 | – | – | 1 |
| Airport | 3 | 1 | 1 | 1 | 1 | – | – | 1 |
| Port | 3 | 1 | 1 | 1 | 1 | 1 | 1 | 1 |
| HQ | 4 | 1 | 1 | 1 | 1 | – | – | 1 |
| Bridge | 0 | 1 | 1 | 1 | 1 | – | – | 1 |

Bridge is this project's addition: a road tile laid over river or sea, with road costs. The source data does not list it separately.

## Base damage

Each cell is the percentage of a full-health unit's HP that a full-health attacker removes before terrain and luck. A single number is the primary weapon. `P/S` is primary/secondary; `–/S` means only the secondary weapon can hit that target. "–" means the attacker cannot target that unit. Unarmed units (SUP, THL, LSH) have no row.

| Attacker ↓ / Defender → | INF | BZK | SCT | SUP | LTK | HTK | ART | RKT | FLK | SAM | THL | GUN | FTR | BMR | LSH | CRU | SUB | BSH |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| INF | 55 | 45 | 12 | 12 | 5 | 1 | 15 | 25 | 5 | 25 | 30 | 7 | – | – | – | – | – | – |
| BZK | –/65 | –/55 | 85/18 | 75/20 | 55/6 | 15/1 | 70/32 | 85/35 | 65/6 | 85/35 | –/35 | –/9 | – | – | – | – | – | – |
| SCT | 70 | 65 | 35 | 45 | 6 | 1 | 45 | 55 | 4 | 28 | 35 | 10 | – | – | – | – | – | – |
| LTK | –/75 | –/70 | 85/40 | 75/54 | 55/6 | 15/1 | 70/45 | 85/55 | 65/5 | 85/30 | –/40 | –/10 | – | – | 10 | 5 | 1 | 1 |
| HTK | –/105 | –/95 | 105/45 | 105/45 | 85/8 | 55/1 | 105/45 | 105/45 | 105/7 | 105/35 | –/45 | –/12 | – | – | 35 | 45 | 10 | 10 |
| ART | 90 | 85 | 80 | 70 | 70 | 45 | 75 | 80 | 75 | 80 | – | – | – | – | 55 | 65 | 60 | 40 |
| RKT | 95 | 90 | 90 | 80 | 80 | 55 | 80 | 85 | 85 | 90 | – | – | – | – | 60 | 85 | 85 | 55 |
| FLK | 105 | 105 | 60 | 50 | 25 | 10 | 50 | 55 | 45 | 55 | 120 | 120 | 65 | 75 | – | – | – | – |
| SAM | – | – | – | – | – | – | – | – | – | – | 120 | 120 | 100 | 100 | – | – | – | – |
| GUN | –/75 | –/75 | 55/30 | 60/20 | 55/6 | 25/1 | 65/25 | 65/35 | 25/6 | 65/35 | –/95 | –/65 | – | – | 25 | 55 | 25 | 25 |
| FTR | – | – | – | – | – | – | – | – | – | – | 100 | 100 | 55 | 100 | – | – | – | – |
| BMR | 110 | 110 | 105 | 105 | 105 | 95 | 105 | 105 | 95 | 105 | – | – | – | – | 95 | 85 | 95 | 75 |
| CRU | – | – | – | – | – | – | – | – | – | – | –/115 | –/115 | –/55 | –/65 | – | – | 90 | – |
| SUB | – | – | – | – | – | – | – | – | – | – | – | – | – | – | 95 | 25 | 55 | 55 |
| BSH | 95 | 90 | 90 | 80 | 80 | 55 | 80 | 85 | 85 | 90 | – | – | – | – | 95 | 95 | 95 | 50 |

- **Weapon choice.** Use the primary weapon when it has a value against the target and the unit has ammo left; otherwise use the secondary weapon if it has a value; otherwise the attack is not allowed. Only the primary weapon spends ammo.
- **Submerged Submarine.** Values in the SUB column apply to a surfaced Submarine. Only CRU and SUB can attack a submerged one.

## Worked examples

These rows were computed from the tables above with the v1 formula, `floor((base + luck) × attackerShownHP × (100 − stars × defenderShownHP) / 1000)`. Use them as the first engine test cases.

| Attacker (HP) | Defender (HP) | Defender terrain | Base | Damage at luck 0 | Damage at luck 9 |
| --- | --- | --- | ---: | ---: | ---: |
| Light Tank (100) | Infantry (100) | City | 75 | 52 | 58 |
| Infantry (48) | Light Tank (100) | Road | 5 | 2 | 7 |
| Artillery (100) | Heavy Tank (100) | Woods | 45 | 36 | 43 |
| Infantry (100) | Infantry (100) | Mountain | 55 | 33 | 38 |
| Bomber (100) | Infantry (100) | Plains | 110 | 99 | 107 |
| Flak Tank (100) | Gunship (100) | Woods | 120 | 120 | 129 |

The second row is the counterattack to the first at luck 0: the Infantry has 48 HP left, shows 5, and fires back at the Light Tank standing on a road. The Gunship row shows that air units ignore terrain: Woods gives it no stars.
