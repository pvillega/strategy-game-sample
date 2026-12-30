# 01 · Research: the source series and its imitators

The series is Nintendo's **Wars** series: Famicom Wars, the Game Boy Wars games, and Advance Wars. Its rules have been stable since 1988: capture properties with foot soldiers, collect funds from every property each turn, buy units at factories, airports, and ports, and win by capturing the enemy headquarters or destroying every enemy unit.

This page records what the games do. What we build from it is in `02-game-rules.md`.

## Sources and their limits

Everything here was fetched on 2026-11-20 from the English and Japanese Wikipedia APIs, the Advance Wars Fandom wiki, the Advance Wars By Web (AWBW) Fandom wiki, and the GitHub API. The web search tool failed during this research, so nothing below comes from search results.

- **Well sourced:** Advance Wars rules and numbers. The AWBW wiki documents them in detail, including data modules for every unit, terrain, and damage value.
- **Thinly sourced:** the Game Boy Wars games. Wikipedia gives their structure (grid, factions, unit count, what changed per sequel) but no unit stats. I found no unit list or damage data for Game Boy Wars 1, Turbo, or 2.
- **Intro-level only:** the imitators. Their entries below come from Wikipedia summaries or a repository README, not from their rules.

## The Wars series

| Game | Year, platform | Developer | What it established or changed |
| --- | --- | --- | --- |
| Famicom Wars | 1988, Famicom | Nintendo, Intelligent Systems | Red Star vs Blue Moon on a square grid. Funds each turn, units built at factories, seaports, and airports. 16 units: 10 land (2 of them foot soldiers), 4 air, 2 sea. Only foot soldiers capture. Win by capturing the HQ or destroying all enemy units. |
| Game Boy Wars | 1991, Game Boy | Nintendo, Intelligent Systems | Red Star vs White Moon. Square tiles with alternate rows shifted half a tile, so each touches six neighbours and units travel straight along rows. Adds a limited-vision mode. 36 maps, 24 unit types, up to 50 units per army. Land units come from cities or factories, air units from airports, ships from harbors. |
| Game Boy Wars Turbo | 1997, Game Boy | Hudson Soft | Same game with a much faster computer opponent and 50 new maps. No two-player mode. |
| Game Boy Wars 2 | 1998, Game Boy / Color | Hudson Soft | Shows the tiles a unit can move to or attack. 54 new maps. |
| Super Famicom Wars | 1998, Super Famicom | Intelligent Systems | Back to a square grid. Four armies (adds Green Earth and Yellow Comet), fog of war, 24 units, 60-unit cap, generals with small passive bonuses. |
| Game Boy Wars 3 | 2001, Game Boy Color | Hudson Soft | Remodelled after Hudson's Nectaris. Indirect units can move and attack in one turn. A second resource, materials, is produced by construction units. Units gain ranks D to S and can promote. Its damage formula adds flanking, zone of control, and support from adjacent allies. |
| Advance Wars | 2001, Game Boy Advance | Intelligent Systems | First release outside Japan. 18 units, two to four armies, fog of war, weather, and commanding officers (COs) with a chargeable CO Power. |
| Advance Wars 2: Black Hole Rising | 2003, GBA | Intelligent Systems | Adds Super CO Powers. |
| Advance Wars: Dual Strike | 2005, DS | Intelligent Systems | Adds Tag CO Powers, which give a second move in one turn. |
| Advance Wars: Days of Ruin | 2008, DS | Intelligent Systems | Darker tone. CO Powers weakened into a "CO zone" around one unit. Units level up (I, II, Vet). New units such as Bike, Flare, Anti-Tank, Duster, Seaplane, Gunboat. Online multiplayer. |

The Wikipedia articles disagree on the Game Boy Wars year (1990 in one, 1991 in another) and the Fandom wiki dates Turbo to 1998. The years above follow each game's own Wikipedia article.

Wikipedia states that apart from the grid and the faction name, the rules of the early games are identical, and that the armies within a game are identical too. Factions are colours, not unit sets.

## Rules the series shares

These are the Advance Wars rules as the AWBW wiki documents them. `02-game-rules.md` adopts most of them.

- **Turns.** A day is one turn for each army in a fixed order. On your turn you may order every unit once and build at every production property.
- **Properties.** HQ, city, base (factory), airport, port. Each pays 1,000 funds at the start of its owner's turn by default. Bases build land units, airports air units, ports sea units. Units start their turn on an owned property of the right kind to be resupplied and repaired by 2 HP, paying 10% of the unit's price per HP.
- **Capture.** A property has 20 capture points. A foot soldier's Capture order removes its current HP (1 to 10) from them, so a healthy unit needs two turns. Leaving the tile or dying resets the count.
- **Units.** Every unit has 10 displayed HP, stored as 100. A damaged unit attacks proportionally weaker. Each unit has a cost, movement points, a movement type, vision, a firing range, ammo, and fuel.
- **Movement.** Each terrain costs each movement type a number of movement points, or is impassable. Units pass through friendly units but not enemy ones. One fuel is spent per movement point; air and sea units also burn fuel every day and are destroyed at zero.
- **Combat.** Damage comes from a table of base percentages per attacker and defender type, scaled by the attacker's HP, reduced 10% per terrain defense star (scaled by the defender's HP), plus 0 to 9 points of luck. Direct units move then attack and are counterattacked. Indirect units fire at range without moving and are not counterattacked. Air units get no terrain defense.
- **Transports.** APC and transport helicopter carry one foot soldier, the lander two land units, the cruiser two helicopters. The APC also resupplies adjacent units.
- **Fog of war.** Optional. Each unit reveals tiles within its vision range. Woods and reefs hide units unless you are adjacent. Foot soldiers on mountains see 3 tiles further. A unit that walks into a hidden enemy stops and loses its turn.
- **Winning.** Capture the enemy HQ, or destroy all of an army's units. Optional: a day limit, after which the most properties wins, and a property-count target.
- **COs.** From Advance Wars on, each army picks a commander with a passive bonus and a power that charges from damage dealt and taken. AWBW treats this as an optional setting.
- **Weather.** Rain and snow raise movement costs and, in fog, cut vision.

## Map balance: first-turn advantage

The army that moves first captures and builds first, and on a symmetric map that advantage never fully disappears. The AWBW community's standard correction is to give the second player about half a turn back. The most common form is one pre-deployed Infantry for the second player on a map with two starting bases each. Larger maps dilute the advantage; the AWBW wiki puts the practical minimum at 8×8 for two players and says typical competitive two-player maps are about 20×20. Contested neutral bases in the centre are avoided because the first to take one snowballs.

## Predecessors and imitators

| Game | Relation | Notes |
| --- | --- | --- |
| Daisenryaku (SystemSoft, from 1985) | Predecessor | Japanese hex war game series in which you capture cities and factories for resources. It predates Famicom Wars. |
| Nectaris / Military Madness (Hudson Soft, 1989) | Parallel design | Hex map on the Moon. No production: factories hold units you capture. Zone of control, surround penalties, unit experience. Game Boy Wars 3 borrowed its combat. |
| Battle Isle (Blue Byte, 1991) | Inspired by Nectaris | Hex map, heavy logistics (fuel and ammo transports), simultaneous split-screen turns in the first game. |
| UniWar (2009, mobile) | Imitator | Hex map, bases pay credits, three asymmetric races, online play for up to eight. |
| Warbits (2016, iOS) | Imitator | Stated aim was an Advance Wars-like for mobile. |
| Tiny Metal (2017) | Imitator | Advance Wars named as a key influence. |
| Wargroove (Chucklefish, 2019) | Imitator | Fantasy setting, commanders, online multiplayer, map and campaign editor. |
| Advance Wars By Web (AWBW) | Fan implementation | Browser-based, turn-by-turn online play of Advance Wars rules with configurable settings, timers, and a map editor. The closest existing thing to this project and the source of the rule structure we follow. |
| Athena Crisis (Nakazawa Tech) | Imitator, open core | TypeScript, runs in the browser. The engine source is MIT licensed; its README says the campaign, multiplayer, art, music, and content are not open source. |
| Commander Wars | Open-source clone | C++ desktop Advance Wars clone, LGPL-3.0. |

## What this means for our design

- The Advance Wars rule set is the one to follow: it is the most refined version, it is documented in detail, and it has years of online play behind it. The game takes its structure (capture, funds, production, the combat formula); the unit numbers, terrain values, and damage table are this project's own (`03-data-tables.md`).
- The Game Boy Wars grid can carry those rules. English Wikipedia says the Game Boy games kept the Famicom Wars rules and changed only the grid. The v1 numbers, set for hexes, still need a playtest pass.
- Factions can be cosmetic, as they were in every game before COs. Japanese Wikipedia notes one built-in asymmetry in the early games: Red Star always moves first, and the Moon army starts with slightly more captured territory.
- COs, weather, unit levels, and materials are each a later addition to a game that worked without them. They can all wait.
- Play-by-turn over the web with a per-turn timer is a proven format (AWBW).
