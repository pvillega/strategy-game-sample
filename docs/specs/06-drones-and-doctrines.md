# 06 · Drones and doctrines (draft)

Drones fit this game with five new units, three new rules, and an optional Drone doctrine that gives up heavy armour, strike aircraft, and warships to get them. Decided: it is built as milestone 5, after fog of war, behind a match setting that is off by default. Every number on this page is an unplaytested draft.

`data/drones-v1-draft.json` holds this page's data. The engine merges it over `data/rules-v1.json`, which stays unchanged.

## Evaluation

Reasons to add it:

- **It gives the game its own identity.** The base game is Advance Wars rules on a hex grid. No Wars game has this part.
- **It gives fog of war more to do.** Cheap aerial scouting, indirect fire that depends on it, and a unit whose job is to deny both.
- **The rules already price expendable units.** Each property builds one unit per turn, so a one-way drone costs a build turn as well as funds.

What it costs:

- Five units, three rules, and one match setting. The message protocol does not change.
- 76 new damage values, none of them played.
- One asymmetric matchup to balance, on a hex grid whose own balance is still untested.

So the base game ships first, drones come in milestone 5, and mirror matches (both players on the same doctrine) are played before mixed ones.

## What the war shows, and what the game takes from it

Sources: the English Wikipedia articles "Drone warfare", "Aerial warfare in the Russo-Ukrainian war", "Fiber optic drone", "MAGURA V5", and "Sea Baby", fetched 2026-11-20. Many figures in them are claims by the governments involved. I used them to choose mechanics, not numbers.

| What the sources describe | What the game does with it |
| --- | --- |
| The main roles of drones are reconnaissance and artillery spotting. | Recon Drone: a cheap flying unit with long vision and no weapon. Under fog, indirect units can fire at what it sees. |
| First-person-view (FPV) attack drones are one-way, cost a few hundred dollars, and are flown by small teams from 5 to 20 km away. | Drone Team: a foot unit that fires at range 2–4. Each shot spends one drone from its ammo. |
| Heavy multirotor "bomber" drones carry 15–30 kg for 15–30 km and come back. | Bomber Drone: a reusable flying unit with little fuel and three bombs. |
| Explosive unmanned boats, with a stated range of up to 800 km and warheads up to 850 kg, have repeatedly hit the Black Sea Fleet. | Naval Drone: a cheap ship that is destroyed when it attacks. |
| Electronic warfare is everywhere on the front; one cited report says 90% of one side's FPV drones were crashing to jamming in late 2023. | Jammer: enemy drone attacks on targets near it deal half damage. |
| A one-way attack drone of about $20,000 is shot down with a missile of about $430,000. Soldiers shoot small drones down with machine guns, rifles, and shotguns. | SAM Launchers and Fighters cannot target drones. Machine guns and the Flak Tank can. |
| Fibre-optic drones cannot be jammed but trail a cable of limited length. | Left out of the first set. A natural second unit: a Drone Team with shorter range that ignores Jammers. |
| Interceptor drones, long-range strikes on refineries and airbases, ground robots, and partial AI autonomy. | Left out. The game has no infrastructure to strike, and each of the others is a further unit or rule. |

One point shapes the faction design: both armies use drones at scale. Ukraine formed a dedicated drone branch in 2024 and Russia in 2025, and Wikipedia quotes a December 2025 Atlantic Council article saying the drone war was turning in Russia's favour. "A conventional army against a drone army" is a game simplification, not a description of either side.

## New units

| ID | Unit | Class | Built at | Cost | Move | Move type | Vision | Range | Ammo | Fuel | Fuel/day | Special |
| --- | --- | --- | --- | ---: | ---: | --- | ---: | --- | --- | ---: | ---: | --- |
| RDR | Recon Drone | drone | Factory | 3000 | 7 | air | 5 | – | – | 30 | 5 | – |
| BDR | Bomber Drone | drone | Factory | 7000 | 5 | air | 2 | 1 | 3 | 30 | 5 | Jammable |
| DTM | Drone Team | foot | Factory | 6000 | 3 | foot | 2 | 2–4 | 4 | 99 | 0 | Jammable; cannot capture |
| NDR | Naval Drone | ship | Port | 6000 | 7 | sea | 2 | 1 | itself | 40 | 1 | One-way; jammable; can attack a submerged Submarine |
| JAM | Jammer | vehicle | Factory | 6000 | 5 | tires | 2 | – | – | 50 | 0 | Jams enemy drone attacks within 2 hexes |

- **Recon Drone.** Compare the Scout: 3,500, vision 4, wheeled, armed. The Recon Drone is cheaper and flies over anything, but is unarmed and falls out of the sky after a few turns without resupply.
- **Bomber Drone.** A cheaper, weaker Gunship that needs no Airport. It hits foot units and vehicles only.
- **Drone Team.** An indirect unit like Artillery (6,500, range 2–3): it attacks only if it has not moved, and is never counterattacked. It walks, so it can stand on Mountains and ride in a Supply Truck or Transport Heli. It has four shots before it needs resupply, and it dies like Infantry. Range 2–4 covers 54 hex tiles against Artillery's 30.
- **Naval Drone.** A cheap answer to big ships: 80 base damage to a Battleship that costs 26,000. A Cruiser barely scratches it (25), and it is the Drone doctrine's only way to hit a submerged Submarine.
- **Jammer.** An unarmed truck. Its radius of 2 covers 19 tiles including its own.

## New rules

### Drone class

Recon Drone and Bomber Drone have the class `drone`.

- They are built at Factories, and are repaired and resupplied on an owned HQ, City, or Factory. A Supply Truck resupplies them like any adjacent unit.
- They move as air units, get no terrain defense stars, and are never hidden by Woods or Reefs.
- They burn fuel every day and are destroyed at 0, as other air units are.
- **A drone-class unit may not end its move on a property owned by another player.** Without this, a 3,000-fund drone parked on a Factory would stop it building.
- No transport carries them.

### One-way attack

When a Naval Drone attacks, damage is worked out as for any attack, using its shown HP. The Naval Drone is then removed. There is no counterattack. Its owner is not routed if other units remain.

### Jamming

- A Jammer jams every tile within 2 hexes of itself.
- When a jammable unit (Drone Team, Bomber Drone, Naval Drone) attacks, and the target stands on a tile jammed by a Jammer belonging to the target's owner, the formula's `attack` term is 50 instead of 100.
- Several Jammers do not stack. A Jammer does not affect its own side's drones.
- Under fog, a Jammer the attacker cannot see still jams. The attacker's damage preview shows the unjammed value, so a low result tells them a Jammer is near.

### Changes to base rules

- **Terrain stars.** `02-game-rules.md` gives no stars to Helis and Planes. Read that as any unit with the `air` move type.
- **Capture.** Only units with `canCapture` capture. The Drone Team is a foot unit without it.
- **Submerged Submarines** can be attacked by Cruisers, Submarines, and Naval Drones. Without this, the Drone doctrine has no unit that can touch one.

### Readings chosen in milestone 5

The rules above left these open; the engine implements them as written here.

- **Jamming range.** "Within 2 hexes" is hex distance from the Jammer to the target's tile, at most 2, so the Jammer's own tile and the 18 around it. Only a Jammer on the map jams; one carried in a Landing Ship does not.
- **Jammed counterattacks.** A counterattack is an attack, so a jammable defender that fires back (the Bomber Drone) does so at attack 50 when the unit it hits stands within 2 hexes of that unit's owner's Jammer. The damage preview's counter range shows this too, for Jammers the attacker sees.
- **Damage preview under fog.** The preview counts only the Jammers the attacker sees. A seen Jammer shows the jammed value and a "Jammed" note; a hidden one shows the unjammed value.
- **One-way and counterattacks.** A Naval Drone never counterattacks either. Its only attack spends it, and a counterattack is not an order. Its attack reports `attacked` and then `destroyed` for the Naval Drone, with no reason, as for combat.
- **Drones on properties.** A drone-class unit may fly over any property and end on neutral and own ones. Like every order, the rule is judged on what its player sees, so under fog it uses the last known owner. If the property changed hands out of sight, the drone stops on the last tile of its path where it may stand and that is free, at worst its starting tile. It then loses its action, as in an ambush. No new event is sent: the player sees the shortened move and, from there, the property's new owner.
- **Servicing and upkeep.** A drone repaired and resupplied on an owned HQ, City, or Factory pays no fuel upkeep that turn, as an air unit on its owned Airport does.
- **Drone Team on Mountains.** It is a foot unit, so it gets the Mountain vision bonus of 3.
- **Doctrines are public.** Every seat's view includes the unit set and each seat's doctrine.
- **Unit set and maps.** Map files may pre-deploy only the 18 base units, whatever the unit set.

## Doctrines

The match setting **Unit set** has two values.

- **Classic** (default): every player builds the 18 base units. Nothing on this page applies.
- **Doctrines:** the host gives each seat a doctrine when creating the match, and everyone can see it. A doctrine is a list of the units that seat may build. Colour stays cosmetic and separate.

| ID | Unit | Conventional | Drone |
| --- | --- | :---: | :---: |
| INF | Infantry | ✓ | ✓ |
| BZK | Bazooka | ✓ | ✓ |
| SCT | Scout | ✓ | ✓ |
| SUP | Supply Truck | ✓ | ✓ |
| LTK | Light Tank | ✓ | ✓ |
| HTK | Heavy Tank | ✓ | – |
| ART | Artillery | ✓ | ✓ |
| RKT | Rocket Launcher | ✓ | – |
| FLK | Flak Tank | ✓ | ✓ |
| SAM | SAM Launcher | ✓ | ✓ |
| THL | Transport Heli | ✓ | ✓ |
| GUN | Gunship | ✓ | – |
| FTR | Fighter | ✓ | – |
| BMR | Bomber | ✓ | – |
| LSH | Landing Ship | ✓ | ✓ |
| CRU | Cruiser | ✓ | – |
| SUB | Submarine | ✓ | – |
| BSH | Battleship | ✓ | – |
| RDR | Recon Drone | ✓ | ✓ |
| BDR | Bomber Drone | – | ✓ |
| DTM | Drone Team | – | ✓ |
| NDR | Naval Drone | – | ✓ |
| JAM | Jammer | ✓ | ✓ |
| | **Buildable units** | **20** | **15** |

The Conventional doctrine is the base game plus the two units any modern army has. The Drone doctrine has no Heavy Tank, Rocket Launcher, Gunship, Fighter, Bomber, Cruiser, Submarine, or Battleship. It needs an Airport only for the Transport Heli and a Port only for Landing Ships and Naval Drones.

A doctrine limits building only. Pre-deployed units on a map are usable whatever the doctrine.

### Where each doctrine is weakest

For each enemy unit, this is the highest base damage any unit of the attacking doctrine has against it. The four lowest are shown for each direction.

| Doctrine attacking | Enemy unit | Best base damage | Dealt by |
| --- | --- | ---: | --- |
| Drone | Heavy Tank | 40 | Artillery |
| Drone | Light Tank | 60 | Artillery |
| Drone | Flak Tank | 60 | Artillery |
| Drone | Cruiser | 65 | Naval Drone |
| Conventional | Light Tank | 90 | Bomber |
| Conventional | Flak Tank | 90 | Bomber |
| Conventional | Landing Ship | 90 | Bomber, Submarine, Battleship |
| Conventional | Naval Drone | 90 | Bomber, Submarine, Battleship |

As drafted, the Drone doctrine's answers are weaker across the board: its best hit on a Heavy Tank is 40, while the Conventional doctrine has a unit that does 90 or more to everything the Drone doctrine fields. The Drone doctrine has to win on price, on information under fog, and on forcing the opponent to buy Flak Tanks and Jammers. Whether that is enough is the first thing to playtest.

## Damage

These values come from the weapon-and-armour model in `03-data-tables.md`, which `scripts/generate-rules.ts` also uses for the base units, so the tables can be regenerated when the model changes.

- **Taking damage.** Recon Drone and Bomber Drone are hit as the drone armour class: only rifles, machine guns, anti-air guns, and naval anti-air can hit them, so SAM Launchers and Fighters cannot. A Drone Team is hit as a soft target, like Infantry. A Jammer is hit as a light vehicle, like a SAM Launcher. A Naval Drone is hit as a boat, like a Landing Ship.
- **Dealing damage.** A Drone Team deals 80% of Artillery's howitzer, a Bomber Drone 80% of the better of the Gunship's two weapons, both against foot units and vehicles only. A Naval Drone deals 130% of the Submarine's torpedo against ships. Results are rounded as in the model.
- No drone unit can attack a Recon Drone, Bomber Drone, or Naval Drone.

### Dealt by the new units

| Attacker ↓ / Defender → | INF | BZK | SCT | SUP | LTK | HTK | ART | RKT | FLK | SAM | LSH | CRU | SUB | BSH | DTM | JAM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BDR | 55 | 55 | 50 | 50 | 35 | 15 | 50 | 50 | 35 | 50 | – | – | – | – | 55 | 50 |
| DTM | 70 | 70 | 60 | 60 | 50 | 30 | 60 | 60 | 50 | 60 | – | – | – | – | 70 | 60 |
| NDR | – | – | – | – | – | – | – | – | – | – | 115 | 65 | 70 | 80 | – | – |

### Taken by the new units

`P/S` cells follow `03-data-tables.md`: primary/secondary weapon.

| Attacker ↓ / Defender → | RDR | BDR | DTM | NDR | JAM |
| --- | ---: | ---: | ---: | ---: | ---: |
| INF | 25 | 25 | 50 | – | 15 |
| BZK | –/30 | –/30 | –/60 | 15 | 75/25 |
| SCT | 35 | 35 | 65 | – | 30 |
| LTK | –/35 | –/35 | –/70 | 15 | 70/30 |
| HTK | –/40 | –/40 | –/85 | 20 | 100/35 |
| ART | – | – | 85 | 55 | 75 |
| RKT | – | – | 95 | 65 | 85 |
| FLK | 120 | 120 | 95 | – | 45 |
| GUN | –/35 | –/35 | –/70 | 35 | 60/30 |
| BMR | – | – | 100 | 90 | 100 |
| CRU | –/110 | –/110 | – | 25 | – |
| SUB | – | – | – | 90 | – |
| BSH | – | – | 90 | 90 | 85 |
| BDR | – | – | 55 | – | 50 |
| DTM | – | – | 70 | – | 60 |

### Worked examples

Computed with the formula in `02-game-rules.md`. With `defense` at 100 it is `(base × attack + luck × 100) × attackerShownHP × (100 − stars × defenderShownHP) // 100000`.

| Attacker (100 HP) | Defender (100 HP) | Defender terrain | Base | Attack | Damage at luck 0 | Damage at luck 9 | Note |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| Drone Team | Light Tank | Plains | 50 | 100 | 45 | 53 | Not jammed |
| Drone Team | Light Tank | Plains | 50 | 50 | 22 | 30 | Target within 2 hexes of its owner's Jammer |
| Bomber Drone | Infantry | City | 55 | 100 | 44 | 51 | Not jammed |
| Naval Drone | Battleship | Sea | 80 | 100 | 80 | 89 | The Naval Drone is destroyed |
| Flak Tank | Bomber Drone | Woods | 120 | 100 | 120 | 129 | Air unit, so Woods gives no stars |

## Alternatives

| Option | Why it lost |
| --- | --- |
| FPV drones as units on the map | A swarm of cheap flying units blocks tiles and needs fuel tracked every turn, for something that is used once. Treating the drones as a team's ammunition matches how they are used. Decided: ammunition. |
| Factions named after real countries | You chose a generic theme. Both real armies field drones, so "the drone country" would be wrong. The war is ongoing: Nintendo delayed *Advance Wars 1+2: Re-Boot Camp* in 2022 because of it. Doctrines keep the gameplay you asked for without the label. Decided: doctrines. |
| Drones for everyone, no doctrines | Simpler to balance, and the fallback if the asymmetric matchup cannot be made fair: give both sides all 23 units. It loses the "fewer conventional options, more drones" army. |
| A third doctrine or more drone types now | Each addition multiplies the matchups to test. Fibre-optic teams and interceptor drones are the first candidates once these five work. |

## Risks

- **The Drone doctrine is probably too weak as drafted.** See the table above. Earliest signal: the first Conventional-against-Drone playtests. First levers: Drone Team damage and ammo, Bomber Drone cost.
- **Cheap flying units as blockers.** A unit cannot enter a tile holding an enemy unit, so 3,000-fund Recon Drones can plug gaps that Infantry cannot reach. The property rule stops the worst case. Earliest signal: players lining up Recon Drones in playtests. Fix: let units pass through enemy drone-class units.
- **Jamming may be too strong or invisible.** Half damage in 19 tiles for 6,000 funds, and the attacker may not know why. Earliest signal: players never attacking near a Jammer. Levers: radius 1, or 75 instead of 50.
- **The subject is a current war.** Names here are generic on purpose. Keep real equipment names and insignia out of the art as well.
