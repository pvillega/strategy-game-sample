import { describe, expect, it } from "vitest"
import twinRivers from "../../../maps/twin-rivers.json"
import coralStrait from "../../../maps/coral-strait.json"
import triValley from "../../../maps/tri-valley.json"
import fourCorners from "../../../maps/four-corners.json"
import type { Action, Command, Tile } from "@game/protocol"
import {
  ENABLED_UNITS,
  apply,
  attackTargets,
  buildableUnits,
  canEndOn,
  canLoad,
  combatDamage,
  createGame,
  damagePreview,
  distance,
  eventsFor,
  findUnit,
  formatMap,
  idRollsNeeded,
  mapStats,
  neighbours,
  pathTo,
  pixelToTile,
  playerView,
  propertyAt,
  reachable,
  rules,
  tileToPixel,
  unitCount,
  unitVisible,
  validate,
  validateMap,
  validateUnitSet,
  vision,
  type GameState,
  type MapFile,
  type Unit,
} from "../src"

// An 8×8 plains map: seat 0's HQ and Factory on the top row, seat 1's on the bottom row,
// and a neutral City in the middle.
function testMap(overrides: Partial<MapFile> = {}): MapFile {
  const tiles = Array<string>(64).fill("plains")
  const properties: MapFile["properties"] = [
    { col: 0, row: 0, type: "hq", owner: 0 },
    { col: 2, row: 0, type: "factory", owner: 0 },
    { col: 7, row: 7, type: "hq", owner: 1 },
    { col: 5, row: 7, type: "factory", owner: 1 },
    { col: 4, row: 4, type: "city", owner: null },
  ]
  for (const p of properties) tiles[p.row * 8 + p.col] = p.type
  return { name: "Test", width: 8, height: 8, seats: 2, tiles, properties, units: [], ...overrides }
}

function place(s: GameState, type: string, owner: number, col: number, row: number, hp = 100): Unit {
  const unit: Unit = { id: s.nextUnitId!++, type, owner, col, row, hp, fuel: rules.units[type].fuel, ammo: rules.units[type].ammo, ready: true }
  if (rules.units[type].cargo) unit.cargo = []
  s.units.push(unit)
  s.players[owner].hadUnit = true
  return unit
}

/** Puts a unit straight into a transport, as a Load order would. */
function carry(s: GameState, transport: Unit, type: string): Unit {
  const unit = place(s, type, transport.owner, transport.col, transport.row)
  s.units = s.units.filter((u) => u !== unit)
  transport.cargo!.push(unit)
  return unit
}

function setTiles(s: GameState, id: string, tiles: [number, number][]) {
  for (const [col, row] of tiles) s.tiles[row * s.width + col] = id
}

const t = (col: number, row: number): Tile => ({ col, row })
const order = (unit: Unit, path: [number, number][], action: Action): Command => ({
  c: "order",
  unit: unit.id,
  path: path.map(([col, row]) => t(col, row)),
  action,
})
const endTurns = (s: GameState, n: number) => {
  let events: ReturnType<typeof apply>["events"] = []
  for (let i = 0; i < n; i++) ({ state: s, events } = apply(s, { c: "endTurn" }))
  return { state: s, events }
}

describe("hex grid", () => {
  it("measures the distance examples from 02-game-rules.md", () => {
    expect(distance({ col: 0, row: 0 }, { col: 3, row: 4 })).toBe(5)
    expect(distance({ col: 0, row: 0 }, { col: 0, row: 4 })).toBe(4)
    expect(distance({ col: 2, row: 1 }, { col: 5, row: 1 })).toBe(3)
  })

  it("lists six neighbours at distance 1, using the row's shift", () => {
    expect(neighbours({ col: 3, row: 2 })).toEqual(
      expect.arrayContaining([{ col: 2, row: 1 }, { col: 3, row: 1 }, { col: 2, row: 3 }, { col: 3, row: 3 }]),
    )
    expect(neighbours({ col: 3, row: 3 })).toEqual(
      expect.arrayContaining([{ col: 3, row: 2 }, { col: 4, row: 2 }, { col: 3, row: 4 }, { col: 4, row: 4 }]),
    )
    for (const n of neighbours({ col: 3, row: 3 })) expect(distance({ col: 3, row: 3 }, n)).toBe(1)
  })

  it("picks the tile under the pointer on both sides of every edge", () => {
    const size = 20
    for (const row of [0, 1, 2, 5]) {
      for (const col of [0, 1, 4]) {
        const centre = tileToPixel({ col, row }, size)
        for (const n of neighbours({ col, row })) {
          const other = tileToPixel(n, size)
          const at = (f: number) => pixelToTile(centre.x + (other.x - centre.x) * f, centre.y + (other.y - centre.y) * f, size)
          expect(at(0.45)).toEqual({ col, row })
          expect(at(0.55)).toEqual(n)
        }
      }
    }
  })
})

describe("combat formula", () => {
  // The worked examples table in 03-data-tables.md.
  it.each([
    ["LTK", 100, "INF", 100, "city", 52, 58],
    ["INF", 48, "LTK", 100, "road", 2, 7],
    ["ART", 100, "HTK", 100, "woods", 36, 43],
    ["INF", 100, "INF", 100, "mountain", 33, 38],
    ["BMR", 100, "INF", 100, "plains", 99, 107],
    ["FLK", 100, "GUN", 100, "woods", 120, 129],
  ])("%s (%i) against %s (%i) on %s", (attacker, attackerHp, defender, defenderHp, terrain, luck0, luck9) => {
    const a = { type: attacker, hp: attackerHp }
    const d = { type: defender, hp: defenderHp }
    expect(combatDamage(a, d, terrain, 0)).toBe(luck0)
    expect(combatDamage(a, d, terrain, 9)).toBe(luck9)
  })

  it("falls back to the secondary weapon when out of ammo", () => {
    // Light Tank against Light Tank: primary 55, secondary 6.
    expect(combatDamage({ type: "LTK", hp: 100, ammo: 0 }, { type: "LTK", hp: 100 }, "road", 0)).toBe(6)
    expect(combatDamage({ type: "ART", hp: 100, ammo: 0 }, { type: "INF", hp: 100 }, "road", 0)).toBeNull()
  })
})

const STARTER_MAPS = [twinRivers, coralStrait, triValley, fourCorners] as MapFile[]

describe("maps", () => {
  it("accepts the built-in maps", () => {
    for (const map of STARTER_MAPS) expect(validateMap(map)).toEqual([])
    expect(STARTER_MAPS.map((m) => m.seats)).toEqual([2, 2, 3, 4])
  })

  it.each(STARTER_MAPS)("joins $name roads to mainland properties and both banks of each bridge", (map) => {
    const key = (t: Tile) => t.row * map.width + t.col
    const adjacent = (t: Tile) => neighbours(t).filter((n) => n.col >= 0 && n.row >= 0 && n.col < map.width && n.row < map.height)
    const road = (t: Tile) => ["road", "bridge", "hq", "city", "factory", "airport", "port"].includes(map.tiles[key(t)])
    const seen = new Set<number>()
    const open: Tile[] = [map.properties.find((p) => p.type === "hq" && p.owner === 0)!]
    while (open.length) {
      const t = open.pop()!
      if (seen.has(key(t))) continue
      seen.add(key(t))
      open.push(...adjacent(t).filter((n) => road(n) && !seen.has(key(n))))
    }
    const disconnected: Tile[] = []
    for (let row = 0; row < map.height; row++) for (let col = 0; col < map.width; col++) {
      const t = { col, row }
      if (!road(t)) continue
      if (!seen.has(key(t))) disconnected.push(t)
      const terrain = map.tiles[key(t)]
      if (terrain === "road" || terrain === "bridge") {
        // A road may end at a property, but not as an isolated tile or a stub in a field.
        expect(adjacent(t).filter(road).length, `${terrain} at ${col},${row}`).toBeGreaterThanOrEqual(2)
      }
      if (terrain === "bridge") {
        // These maps' rivers run east-west; a crossing needs an approach on each bank.
        for (const bank of [row - 1, row + 1]) {
          expect(adjacent(t).some((n) => n.row === bank && road(n)), `bridge at ${col},${row}, bank ${bank}`).toBe(true)
        }
      }
    }
    // Coral Strait's two island Cities intentionally require sea/air transport, not a road causeway.
    expect(disconnected).toEqual(map.name === "Coral Strait" ? [t(9, 7), t(10, 8)] : [])
  })

  it("gives every seat of a starter map the same start and distances, and later seats Infantry by turn order", () => {
    for (const map of STARTER_MAPS) {
      const stats = mapStats(map).map((s) => s!)
      const costs = (s: (typeof stats)[number]) => ({
        owned: s.owned,
        neutral: s.toNeutral.map((n) => `${n.type} ${n.cost}`).sort(),
        hqs: s.toHq.filter((c) => c !== 0).sort(),
      })
      for (const s of stats) {
        expect(costs(s), `${map.name} seat ${s.seat}`).toEqual(costs(stats[0]))
        // The first-turn counter of 02-game-rules.md: seat k of n starts with round(2k / n) Infantry.
        expect(s.units, `${map.name} seat ${s.seat}`).toEqual(Array(Math.round((2 * s.seat) / map.seats)).fill("INF"))
      }
      expect(stats[0].owned.factory).toBe(2)
      // No neutral Factory anywhere, so none in the contested centre.
      expect(map.properties.filter((p) => p.type === "factory" && p.owner === null)).toEqual([])
    }
  })

  it("measures Infantry walking cost from each HQ, and formats maps as the files in maps/ are", () => {
    const [red, blue] = mapStats(testMap())
    // Seat 0's HQ (0,0) to the City (4,4): six steps of cost 1; to seat 1's HQ (7,7): eleven.
    expect(red!.toNeutral).toEqual([{ type: "city", col: 4, row: 4, cost: 6 }])
    expect(red!.toHq).toEqual([0, 11])
    expect(blue!.owned).toMatchObject({ hq: 1, factory: 1, city: 0 })
    // Rivers (cost 2 for Infantry) on both of the HQ's neighbours make every way one more.
    const map = testMap({ tiles: testMap().tiles.map((id, i) => ([1, 8].includes(i) ? "river" : id)) })
    expect(mapStats(map)[0]!.toNeutral[0].cost).toBe(7)
    expect(mapStats({ ...map, properties: map.properties.filter((p) => p.type !== "hq" || p.owner !== 1) })[1]).toBeNull()
    expect(JSON.parse(formatMap(fourCorners as MapFile))).toEqual(fourCorners)
    // One line of tiles per map row, as in maps/twin-rivers.json.
    const rows = formatMap(twinRivers as MapFile).split("\n").filter((line) => line.startsWith('    "'))
    expect(rows).toHaveLength(14)
    expect(rows[0]).toBe(`    ${twinRivers.tiles.slice(0, 18).map((id) => `"${id}"`).join(", ")},`)
  })

  it("gives every seat on Coral Strait a Factory, Airport, and Port, with the Ports joined by sea", () => {
    const map = coralStrait as MapFile
    const owned = (seat: number, type: string) => map.properties.filter((p) => p.owner === seat && p.type === type)
    for (const seat of [0, 1]) for (const type of ["factory", "airport", "port"]) expect(owned(seat, type).length).toBeGreaterThan(0)
    // Flood fill over tiles a sea unit can enter, from seat 0's Port.
    const sea = (t: Tile) => rules.terrain[map.tiles[t.row * map.width + t.col]].moveCost.sea !== undefined
    const seen = new Set<string>()
    const open: Tile[] = [owned(0, "port")[0]]
    while (open.length > 0) {
      const t = open.pop()!
      if (seen.has(`${t.col},${t.row}`)) continue
      seen.add(`${t.col},${t.row}`)
      for (const n of neighbours(t)) if (n.col >= 0 && n.row >= 0 && n.col < map.width && n.row < map.height && sea(n)) open.push(n)
    }
    const port1 = owned(1, "port")[0]
    expect(seen.has(`${port1.col},${port1.row}`)).toBe(true)
    // Shoals and Reefs, so Landing Ships can land and Reefs give cover.
    expect(map.tiles).toContain("shoal")
    expect(map.tiles).toContain("reef")
  })

  it("rejects a map breaking each validation rule", () => {
    const map = testMap()
    map.properties[2].owner = 0 // seat 0 now has two HQs, seat 1 none
    map.properties.push({ col: 1, row: 1, type: "city", owner: null }) // not on city terrain
    map.units = [
      { col: 3, row: 3, type: "INF", owner: 0 },
      { col: 3, row: 3, type: "LTK", owner: 1 },
    ]
    map.tiles[6 * 8 + 6] = "river"
    map.units.push({ col: 6, row: 6, type: "LTK", owner: 1 })
    const errors = validateMap(map).join("\n")
    expect(errors).toMatch(/seat 0 has 2 HQs/)
    expect(errors).toMatch(/seat 1 has 0 HQs/)
    expect(errors).toMatch(/city at \(1,1\) is not on city terrain/)
    expect(errors).toMatch(/two units at \(3,3\)/)
    expect(errors).toMatch(/LTK at \(6,6\) cannot stand on river/)
  })
})

describe("turns and orders", () => {
  it("pays income per property at the start of each turn", () => {
    let s = createGame(testMap())
    expect(s.players[0].funds).toBe(2000)
    s = apply(s, { c: "endTurn" }).state
    expect([s.activeSeat, s.day, s.players[1].funds]).toEqual([1, 1, 2000])
    s = apply(s, { c: "endTurn" }).state
    expect([s.activeSeat, s.day, s.players[0].funds]).toEqual([0, 2, 4000])
  })

  it("validates move paths against terrain cost, enemies, and adjacency", () => {
    const s = createGame(testMap())
    const scout = place(s, "SCT", 0, 1, 2) // 8 MP, tires: plains cost 2
    place(s, "INF", 1, 3, 2)
    const order = (path: [number, number][]) =>
      validate(s, 0, { c: "order", unit: scout.id, path: path.map(([col, row]) => ({ col, row })), action: { a: "wait" } })
    expect(order([[1, 2], [1, 3], [1, 4], [1, 5], [1, 6]])).toBeNull()
    expect(order([[1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]])).toMatch(/costs more/)
    expect(order([[1, 2], [2, 2], [3, 2], [4, 2]])).toMatch(/enemy/)
    expect(order([[1, 2], [1, 4]])).toMatch(/adjacent/)
  })

  it("resolves an attack and the counterattack with the defender's reduced HP", () => {
    const s = createGame(testMap())
    const tank = place(s, "LTK", 0, 4, 2)
    const inf = place(s, "INF", 1, 4, 4) // on the City
    const { state, events } = apply(
      s,
      { c: "order", unit: tank.id, path: [{ col: 4, row: 2 }, { col: 4, row: 3 }], action: { a: "attack", target: { col: 4, row: 4 } } },
      [0, 0],
    )
    // Worked examples 1 and 2: 52 damage, then the 48 HP Infantry hits back for 2 against a tank on plains (1 star).
    // On plains the counter is floor(5 × 5 × (100 − 1 × 10) / 1000) = 2.
    expect(events.filter((e) => e.e === "attacked").map((e) => e.e === "attacked" && e.damage)).toEqual([52, 2])
    expect(state.units.find((u) => u.id === inf.id)!.hp).toBe(48)
    // The tank fires its machine gun at Infantry, which spends no ammo; the Infantry's rifle never runs out.
    expect(state.units.find((u) => u.id === tank.id)).toMatchObject({ hp: 98, ammo: 9, ready: false })
  })

  it("does not let indirect units move and fire, or fire at adjacent units", () => {
    const s = createGame(testMap())
    const art = place(s, "ART", 0, 2, 2)
    place(s, "INF", 1, 3, 2)
    place(s, "INF", 1, 2, 5)
    const attack = (path: [number, number][], target: [number, number]) =>
      validate(s, 0, {
        c: "order",
        unit: art.id,
        path: path.map(([col, row]) => ({ col, row })),
        action: { a: "attack", target: { col: target[0], row: target[1] } },
      })
    expect(attack([[2, 2]], [2, 5])).toBeNull()
    expect(attack([[2, 2]], [3, 2])).toMatch(/cannot be attacked/)
    expect(attack([[2, 2], [2, 3]], [2, 5])).toMatch(/cannot be attacked/)
  })

  it("ends the match when an HQ is captured, handing over the loser's properties", () => {
    let s = createGame(testMap())
    const inf = place(s, "INF", 0, 7, 7)
    const capture: Command = { c: "order", unit: inf.id, path: [{ col: 7, row: 7 }], action: { a: "capture" } }
    s = apply(s, capture).state
    expect(s.properties.find((p) => p.col === 7 && p.row === 7)!.capture).toBe(10)
    s = apply(apply(s, { c: "endTurn" }).state, { c: "endTurn" }).state
    const { state, events } = apply(s, capture)
    expect(events.map((e) => e.e)).toEqual(["captured", "eliminated", "matchOver"])
    expect(state.winner).toBe(0)
    expect(state.properties.find((p) => p.col === 7 && p.row === 7)).toMatchObject({ type: "city", owner: 0 })
    expect(state.tiles[7 * 8 + 7]).toBe("city")
    expect(state.properties.find((p) => p.col === 5 && p.row === 7)!.owner).toBe(0)
    expect(validate(state, 0, { c: "endTurn" })).toMatch(/over/)
  })

  it("resets capture progress when the capturing unit moves off", () => {
    let s = createGame(testMap())
    const inf = place(s, "INF", 0, 4, 4, 50)
    s = apply(s, { c: "order", unit: inf.id, path: [{ col: 4, row: 4 }], action: { a: "capture" } }).state
    expect(s.properties.find((p) => p.col === 4 && p.row === 4)!.capture).toBe(15)
    s = apply(apply(s, { c: "endTurn" }).state, { c: "endTurn" }).state
    s = apply(s, { c: "order", unit: inf.id, path: [{ col: 4, row: 4 }, { col: 4, row: 3 }], action: { a: "wait" } }).state
    expect(s.properties.find((p) => p.col === 4 && p.row === 4)!.capture).toBe(20)
  })

  it("routs a player whose last unit is destroyed", () => {
    const s = createGame(testMap())
    const tank = place(s, "HTK", 0, 4, 2)
    place(s, "INF", 1, 4, 3, 10)
    const { state, events } = apply(
      s,
      { c: "order", unit: tank.id, path: [{ col: 4, row: 2 }], action: { a: "attack", target: { col: 4, row: 3 } } },
      [0, 0],
    )
    expect(events.map((e) => e.e)).toEqual(["attacked", "destroyed", "eliminated", "matchOver"])
    expect(state.winner).toBe(0)
    expect(state.properties.find((p) => p.col === 7 && p.row === 7)).toMatchObject({ type: "city", owner: null })
  })

  it("treats resigning as a rout and only lets the active seat resign", () => {
    const s = createGame(testMap())
    place(s, "INF", 0, 1, 1)
    expect(validate(s, 1, { c: "resign" })).toBe("It is not your turn")
    const { state, events } = apply(s, { c: "resign" })
    expect(events).toEqual([
      { e: "eliminated", seat: 0, reason: "resign" },
      { e: "matchOver", winner: 1 },
    ])
    expect(state.units).toEqual([])
    expect(state.properties.find((p) => p.col === 0 && p.row === 0)).toMatchObject({ type: "city", owner: null })
  })

  it("repairs on owned properties for 10% of the price per shown HP", () => {
    let s = createGame(testMap())
    s = apply(s, { c: "endTurn" }).state
    place(s, "LTK", 0, 2, 0, 48) // on seat 0's Factory, shows 5
    s.players[0].funds = 0
    s = apply(s, { c: "endTurn" }).state
    // Income 2,000; +20 HP to 68 shows 7, costing 2 × 700 = 1,400.
    expect(s.units[0].hp).toBe(68)
    expect(s.players[0].funds).toBe(600)
  })

  it("joins two damaged units of the same type and refunds HP over 100", () => {
    const s = createGame(testMap())
    const a = place(s, "LTK", 0, 1, 3, 60)
    const b = place(s, "LTK", 0, 2, 3, 65)
    s.players[0].funds = 0
    expect(validate(s, 0, { c: "order", unit: a.id, path: [{ col: 1, row: 3 }, { col: 2, row: 3 }], action: { a: "wait" } })).toMatch(/occupied/)
    const { state } = apply(s, { c: "order", unit: a.id, path: [{ col: 1, row: 3 }, { col: 2, row: 3 }], action: { a: "join" } })
    expect(state.units).toHaveLength(1)
    expect(state.units[0]).toMatchObject({ id: b.id, hp: 100, ready: false })
    expect(state.players[0].funds).toBe(1400) // 25 HP over: 2 × 10% of 7,000
  })

  it("builds land units at an owned, empty Factory", () => {
    const s = createGame(testMap())
    const build = (type: string) => validate(s, 0, { c: "build", at: { col: 2, row: 0 }, type })
    expect(build("INF")).toBeNull()
    expect(build("LTK")).toMatch(/funds/)
    expect(build("FTR")).toMatch(/cannot be built at a factory/)
    expect(validate(s, 0, { c: "build", at: { col: 5, row: 7 }, type: "INF" })).toMatch(/own/)
    const { state } = apply(s, { c: "build", at: { col: 2, row: 0 }, type: "INF" })
    expect(state.units[0]).toMatchObject({ type: "INF", owner: 0, hp: 100, ready: false })
    expect(state.players[0].funds).toBe(1000)
  })
})

describe("fuel, ammo, and supply", () => {
  it("burns daily fuel for air and sea units and destroys them at zero, with their cargo", () => {
    const s = createGame(testMap())
    setTiles(s, "sea", [[6, 3], [6, 2]])
    const fighter = place(s, "FTR", 0, 1, 3)
    fighter.fuel = 5
    const heli = place(s, "THL", 0, 2, 3)
    heli.fuel = 2
    const cargo = carry(s, heli, "INF")
    const gunship = place(s, "GUN", 0, 3, 3)
    gunship.fuel = 10
    const sub = place(s, "SUB", 0, 6, 3)
    Object.assign(sub, { fuel: 10, submerged: true })
    const cruiser = place(s, "CRU", 0, 6, 2)
    cruiser.fuel = 10
    const tank = place(s, "LTK", 0, 1, 5)
    tank.fuel = 10

    const { state, events } = endTurns(s, 2)
    expect(events.filter((e) => e.e === "destroyed")).toEqual([
      { e: "destroyed", unit: fighter.id, reason: "fuel" },
      { e: "destroyed", unit: heli.id, reason: "fuel" },
      { e: "destroyed", unit: cargo.id, reason: "transport" },
    ])
    const fuel = (u: Unit) => findUnit(state, u.id)?.fuel
    expect([fuel(gunship), fuel(sub), fuel(cruiser), fuel(tank)]).toEqual([8, 5, 9, 10])
    expect(findUnit(state, cargo.id)).toBeUndefined()
  })

  it("lets a Supply Truck refill adjacent units by order and at the start of its owner's turn", () => {
    let s = createGame(testMap())
    const truck = place(s, "SUP", 0, 3, 3)
    const tank = place(s, "LTK", 0, 4, 3, 50)
    Object.assign(tank, { ammo: 0, fuel: 10 })
    const far = place(s, "ART", 0, 6, 3)
    far.ammo = 0
    const inf = place(s, "INF", 0, 1, 1)
    expect(validate(s, 0, order(inf, [[1, 1]], { a: "supply" }))).toMatch(/cannot supply/)
    const lone = place(s, "SUP", 0, 6, 6)
    expect(validate(s, 0, order(lone, [[6, 6]], { a: "supply" }))).toMatch(/no friendly units/)

    const result = apply(s, order(truck, [[3, 3]], { a: "supply" }))
    expect(result.events).toContainEqual({ e: "supplied", unit: truck.id, units: [tank.id] })
    s = result.state
    expect(findUnit(s, tank.id)).toMatchObject({ ammo: 9, fuel: 70, hp: 50 })
    expect(findUnit(s, far.id)!.ammo).toBe(0)

    // Start of turn: the Bazooka next to the truck is refilled but not repaired; the Fighter on a
    // Factory is not serviced there; the Gunship carried by a Cruiser is refilled.
    const bazooka = place(s, "BZK", 0, 2, 3, 50)
    bazooka.ammo = 0
    const fighter = place(s, "FTR", 0, 2, 0)
    fighter.ammo = 0
    setTiles(s, "sea", [[6, 5]])
    const cruiser = place(s, "CRU", 0, 6, 5)
    const gunship = carry(s, cruiser, "GUN")
    gunship.ammo = 0
    s = endTurns(s, 2).state
    expect(findUnit(s, bazooka.id)).toMatchObject({ ammo: 3, hp: 50 })
    expect(findUnit(s, fighter.id)!.ammo).toBe(0)
    expect(findUnit(s, gunship.id)!.ammo).toBe(6)
  })

  it("refuels and repairs air units on an owned Airport only, which also spares them upkeep", () => {
    const map = testMap()
    map.tiles[0 * 8 + 4] = "airport"
    map.tiles[3 * 8 + 6] = "airport"
    map.properties.push({ col: 4, row: 0, type: "airport", owner: 0 }, { col: 6, row: 3, type: "airport", owner: null })
    let s = createGame(map)
    const bomber = place(s, "BMR", 0, 4, 0, 50)
    Object.assign(bomber, { ammo: 0, fuel: 20 })
    const neutral = place(s, "BMR", 0, 6, 3, 50)
    Object.assign(neutral, { ammo: 0, fuel: 20 })
    s.players[0].funds = 100000
    s = endTurns(s, 2).state
    // Refilled to 99 with no upkeep; repaired 20 HP for 2 × 2,200.
    expect(findUnit(s, bomber.id)).toMatchObject({ ammo: 9, fuel: 99, hp: 70 })
    // A neutral Airport services nothing: 5 upkeep, no refill or repair.
    expect(findUnit(s, neutral.id)).toMatchObject({ ammo: 0, fuel: 15, hp: 50 })
  })
})

describe("transports", () => {
  it("loads a unit it can carry, moves its cargo with it, and unloads onto adjacent tiles", () => {
    let s = createGame(testMap())
    const heli = place(s, "THL", 0, 3, 3)
    const inf = place(s, "INF", 0, 3, 5)
    const tank = place(s, "LTK", 0, 4, 2)
    expect(validate(s, 0, order(tank, [[4, 2], [3, 3]], { a: "load" }))).toMatch(/no friendly transport/)
    expect(validate(s, 0, order(inf, [[3, 5], [3, 4], [3, 3]], { a: "wait" }))).toMatch(/occupied/)
    const loaded = apply(s, order(inf, [[3, 5], [3, 4], [3, 3]], { a: "load" }))
    expect(loaded.events).toContainEqual({ e: "loaded", unit: inf.id, into: heli.id })
    s = loaded.state
    expect(s.units.some((u) => u.id === inf.id)).toBe(false)
    expect(unitCount(s, 0)).toBe(3)
    // Full: a second Infantry cannot load.
    const inf2 = place(s, "INF", 0, 2, 3)
    expect(validate(s, 0, order(inf2, [[2, 3], [3, 3]], { a: "load" }))).toMatch(/no friendly transport/)

    s = endTurns(s, 2).state
    const fly = (to: [number, number]) => order(heli, [[3, 3], [4, 3]], { a: "unload", drops: [{ unit: inf.id, to: t(...to) }] })
    expect(validate(s, 0, fly([7, 3]))).toMatch(/adjacent/)
    expect(validate(s, 0, fly([4, 2]))).toMatch(/occupied/)
    const dropped = apply(s, fly([5, 3]))
    expect(dropped.events).toContainEqual({ e: "unloaded", unit: inf.id, from: heli.id, to: t(5, 3) })
    expect(findUnit(dropped.state, inf.id)).toMatchObject({ col: 5, row: 3, ready: false })
    expect(findUnit(dropped.state, heli.id)!.cargo).toEqual([])
  })

  it("unloads a Landing Ship only from a tile its cargo could stand on", () => {
    const s = createGame(testMap())
    setTiles(s, "sea", [[3, 2], [4, 2], [5, 2]])
    setTiles(s, "shoal", [[2, 2]])
    const ship = place(s, "LSH", 0, 4, 2)
    const tank = carry(s, ship, "LTK")
    const inf = carry(s, ship, "INF")
    const drops = [{ unit: tank.id, to: t(4, 1) }]
    expect(validate(s, 0, order(ship, [[4, 2]], { a: "unload", drops }))).toMatch(/cannot be unloaded from Sea/)
    const both = [
      { unit: tank.id, to: t(1, 1) },
      { unit: inf.id, to: t(2, 1) },
    ]
    const { state } = apply(s, order(ship, [[4, 2], [3, 2], [2, 2]], { a: "unload", drops: both }))
    expect(findUnit(state, tank.id)).toMatchObject({ col: 1, row: 1 })
    expect(findUnit(state, inf.id)).toMatchObject({ col: 2, row: 1 })
    const same = [
      { unit: tank.id, to: t(2, 1) },
      { unit: inf.id, to: t(2, 1) },
    ]
    expect(validate(s, 0, order(ship, [[4, 2], [3, 2], [2, 2]], { a: "unload", drops: same }))).toMatch(/own tile/)
  })

  it("loses the cargo when the transport is destroyed", () => {
    const s = createGame(testMap())
    const flak = place(s, "FLK", 0, 3, 3)
    const heli = place(s, "THL", 1, 4, 3, 10)
    const cargo = carry(s, heli, "INF")
    place(s, "INF", 1, 7, 6)
    const { state, events } = apply(s, order(flak, [[3, 3]], { a: "attack", target: t(4, 3) }), [0, 0])
    expect(events.filter((e) => e.e === "destroyed")).toEqual([
      { e: "destroyed", unit: heli.id },
      { e: "destroyed", unit: cargo.id, reason: "transport" },
    ])
    expect(findUnit(state, cargo.id)).toBeUndefined()
    expect(unitCount(state, 1)).toBe(1)
  })
})

describe("submarines", () => {
  it("dives, burns 5 fuel a day submerged, and can then be hit only by Cruisers and Submarines", () => {
    let s = createGame(testMap())
    setTiles(s, "sea", [[3, 3], [4, 3], [5, 3], [6, 3], [7, 3]])
    setTiles(s, "shoal", [[2, 3]])
    const sub = place(s, "SUB", 0, 3, 3)
    const tank0 = place(s, "LTK", 0, 1, 6)
    expect(validate(s, 0, order(tank0, [[1, 6]], { a: "dive" }))).toMatch(/cannot dive/)
    expect(validate(s, 0, order(sub, [[3, 3]], { a: "surface" }))).toMatch(/Already surfaced/)
    const dived = apply(s, order(sub, [[3, 3]], { a: "dive" }))
    expect(dived.events).toContainEqual({ e: "submerged", unit: sub.id, submerged: true })
    s = endTurns(dived.state, 1).state

    const battleship = place(s, "BSH", 1, 7, 3)
    const view = () => findUnit(s, sub.id)!
    expect(unitVisible(s, 1, view())).toBe(false)
    const tank = place(s, "LTK", 1, 2, 3)
    const cruiser = place(s, "CRU", 1, 4, 3)
    expect(unitVisible(s, 1, view())).toBe(true)
    expect(attackTargets(s, tank, tank, false)).not.toContain(view())
    expect(attackTargets(s, battleship, battleship, false)).not.toContain(view())
    expect(attackTargets(s, cruiser, cruiser, false)).toContain(view())

    // Cruiser 90 against the submerged Sub, which fires back at 1 shown HP: floor(25 × 1 × 100 / 1000) = 2.
    const { events } = apply(s, order(cruiser, [[4, 3]], { a: "attack", target: t(3, 3) }), [0, 0])
    expect(events.filter((e) => e.e === "attacked").map((e) => e.e === "attacked" && e.damage)).toEqual([90, 2])

    view().submerged = false
    expect(attackTargets(s, tank, tank, false)).toContain(view())
    expect(attackTargets(s, battleship, battleship, false)).toContain(view())
    view().submerged = true
    s = endTurns(s, 1).state
    expect(findUnit(s, sub.id)!.fuel).toBe(55)
  })
})

describe("fog of war", () => {
  const fogGame = () => createGame(testMap(), { fog: true })
  const ids = (s: GameState, seat: number) => playerView(s, seat).units.map((u) => u.id)

  it("shows units within vision, except ground and sea units on Woods or Reef seen only from next to them", () => {
    const s = fogGame()
    // Seat 0's Infantry at (1,3) has vision 2.
    setTiles(s, "woods", [[2, 4], [3, 4], [0, 5]])
    setTiles(s, "reef", [[0, 1]])
    const inf = place(s, "INF", 0, 1, 3)
    const near = place(s, "LTK", 1, 3, 3) // distance 2, plains
    const far = place(s, "LTK", 1, 4, 3) // distance 3
    const woodsNext = place(s, "INF", 1, 2, 4) // distance 1, Woods
    const woodsFar = place(s, "INF", 1, 3, 4) // distance 2, Woods
    const heli = place(s, "GUN", 1, 0, 5) // distance 2, Woods, but air
    const reef = place(s, "CRU", 1, 0, 1) // distance 2, Reef
    expect(ids(s, 0).sort((a, b) => a - b)).toEqual([inf.id, near.id, woodsNext.id, heli.id])
    expect(ids(s, 0)).not.toContain(far.id)
    expect(ids(s, 0)).not.toContain(woodsFar.id)
    expect(ids(s, 0)).not.toContain(reef.id)
    // On a Mountain the Infantry sees 3 further, which reaches the far tank but still not into the Woods.
    setTiles(s, "mountain", [[1, 3]])
    expect(ids(s, 0)).toContain(far.id)
    expect(ids(s, 0)).not.toContain(woodsFar.id)
    // Only foot units get the Mountain bonus: a Light Tank there sees its own 3; a Scout's 5 still does not see into Woods.
    expect(unitVisible(s, 0, far, vision({ ...s, units: [{ ...inf, type: "LTK" }] }, 0))).toBe(true)
    expect(unitVisible(s, 0, woodsFar, vision({ ...s, units: [{ ...inf, type: "SCT" }] }, 0))).toBe(false)
    expect(unitVisible(s, 0, near, vision({ ...s, units: [{ ...inf, type: "HTK" }] }, 0))).toBe(false) // HTK sees 1, no bonus

    // Fog off: everything except submerged Submarines.
    const clear = { ...s, settings: { ...s.settings, fog: false } }
    expect(playerView(clear, 0).units).toHaveLength(s.units.length)
  })

  it("reveals an owned property's own tile, but not the tiles around it", () => {
    const s = fogGame()
    const onFactory = place(s, "INF", 0, 5, 7) // on seat 1's Factory
    const beside = place(s, "INF", 0, 6, 7) // next to it
    expect(ids(s, 1)).toContain(onFactory.id)
    expect(ids(s, 1)).not.toContain(beside.id)
  })

  it("hides other seats' funds, the unit counter, and their transports' cargo", () => {
    const s = fogGame()
    const heli = place(s, "THL", 1, 2, 3)
    carry(s, heli, "INF")
    const own = place(s, "THL", 0, 1, 2)
    carry(s, own, "INF")
    const view = playerView(s, 0)
    expect(view.players.map((p) => p.funds)).toEqual([2000, null])
    expect(view.players.map((p) => p.hadUnit)).toEqual([true, null])
    expect(view.nextUnitId).toBeNull()
    expect(view.units.find((u) => u.id === heli.id)!.cargo).toEqual([])
    expect(view.units.find((u) => u.id === own.id)!.cargo).toHaveLength(1)
    expect(JSON.stringify(view)).not.toContain('"known"')
  })

  it("ambushes a move into a hidden unit: the unit stops before it, exhausted, and loses its action", () => {
    const s = fogGame()
    setTiles(s, "woods", [[3, 1]])
    const tank = place(s, "LTK", 0, 1, 1)
    const hidden = place(s, "INF", 1, 3, 1) // distance 2 in Woods: hidden from the tank
    expect(unitVisible(s, 0, hidden)).toBe(false)
    const path: [number, number][] = [[1, 1], [2, 1], [3, 1], [4, 1]]
    expect(validate(s, 0, order(tank, path, { a: "wait" }))).toBeNull()
    const { state, events } = apply(s, order(tank, path, { a: "wait" }))
    expect(events).toEqual([
      { e: "moved", unit: tank.id, path: [t(1, 1), t(2, 1)] },
      { e: "ambushed", unit: tank.id, by: hidden.id },
    ])
    expect(findUnit(state, tank.id)).toMatchObject({ col: 2, row: 1, ready: false, fuel: 69 })
    // Now next to it, the tank sees the ambusher.
    expect(ids(state, 0)).toContain(hidden.id)

    // Once the enemy is in sight, the same path is refused instead.
    const s3 = structuredClone(s)
    s3.units.find((u) => u.id === hidden.id)!.col = 2 // now adjacent and visible: a plain refusal
    expect(validate(s3, 0, order(tank, path, { a: "wait" }))).toBe("The path is blocked by an enemy unit")
  })

  it("judges orders on the seat's view, so refusals reveal nothing hidden", () => {
    const s = fogGame()
    setTiles(s, "woods", [[3, 1]])
    const art = place(s, "ART", 0, 1, 1)
    place(s, "INF", 0, 2, 2) // spotter: next to (3,2), distance 2 from (3,1)
    place(s, "INF", 1, 3, 1) // distance 2 from the Artillery: in range, but hidden in Woods
    const shown = place(s, "INF", 1, 3, 2) // distance 2, plains, next to the spotter
    expect(attackTargets(playerView(s, 0), art, art, false).map((u) => u.id)).toEqual([shown.id])
    const empty = validate(s, 0, order(art, [[1, 1]], { a: "attack", target: t(4, 4) }))
    expect(empty).not.toBeNull()
    expect(validate(s, 0, order(art, [[1, 1]], { a: "attack", target: t(3, 1) }))).toBe(empty)
    expect(validate(s, 0, order(art, [[1, 1]], { a: "attack", target: t(3, 2) }))).toBeNull()
    // A visible enemy still blocks a path.
    expect(validate(s, 0, order(art, [[1, 1], [2, 1], [3, 2]], { a: "wait" }))).toBe("The path is blocked by an enemy unit")
  })

  it("gives units built under fog the caller's random ids, keeping creation order hidden in the state", () => {
    const build = (fog: boolean, ids: number[]) => {
      let s = createGame(testMap(), { fog, startingFunds: 50000 })
      for (const [i, to] of ([[1, 0], [3, 0], [1, 1], [2, 1]] as [number, number][]).entries()) {
        const c: Command = { c: "build", at: t(2, 0), type: "INF" }
        expect(idRollsNeeded(s, c)).toBe(fog ? 1 : 0)
        s = apply(s, c, fog ? [ids[i]] : []).state
        s = endTurns(s, 2).state
        s = apply(s, order(s.units.at(-1)!, [[2, 0], to], { a: "wait" })).state
      }
      return s
    }
    expect(build(false, []).units.map((u) => u.id)).toEqual([1, 2, 3, 4])
    // A roll that is already in use moves on to the next free id.
    const s = build(true, [900, 17, 900, 5])
    expect(s.units.map((u) => u.id)).toEqual([900, 17, 901, 5])
    expect(s.units.map((u) => u.serial)).toEqual([1, 2, 3, 4])
    expect(JSON.stringify(playerView(s, 0))).not.toContain('"serial"')
    expect(JSON.stringify(playerView(s, 1))).not.toContain('"serial"')
    expect(() => apply(createGame(testMap(), { fog: true }), { c: "build", at: t(2, 0), type: "INF" })).toThrow(/random unit id/)

    // Unload puts the cargo back in creation order, which random ids no longer give.
    const u = createGame(testMap(), { fog: true })
    const first = place(u, "INF", 0, 1, 3)
    const heli = place(u, "THL", 0, 3, 3)
    const cargo = carry(u, heli, "INF")
    const last = place(u, "INF", 0, 1, 5)
    for (const [unit, id, serial] of [[first, 40, 1], [heli, 30, 2], [cargo, 20, 3], [last, 10, 4]] as const) Object.assign(unit, { id, serial })
    const { state } = apply(u, order(heli, [[3, 3]], { a: "unload", drops: [{ unit: cargo.id, to: t(4, 3) }] }))
    expect(state.units.map((x) => x.id)).toEqual([40, 30, 20, 10])
  })

  it("lists another seat's units and start-of-turn repairs by id, not creation order", () => {
    const s = createGame(testMap(), { fog: true, startingFunds: 10000 })
    const older = Object.assign(place(s, "INF", 1, 7, 7, 50), { id: 70, serial: 1 }) // on seat 1's HQ
    const newer = Object.assign(place(s, "INF", 1, 5, 7, 50), { id: 60, serial: 2 }) // on seat 1's Factory
    place(s, "INF", 0, 6, 7) // seat 0 sees both
    expect(playerView(s, 0).units.filter((u) => u.owner === 1).map((u) => u.id)).toEqual([newer.id, older.id])

    const { state, events } = endTurns(s, 1)
    const repairs = (seat: number) => eventsFor(s, state, events, seat).flatMap((e) => (e.e === "repaired" ? [e.unit] : []))
    expect(repairs(1)).toEqual([older.id, newer.id]) // the owner sees the real order, which decides who is paid for first
    expect(repairs(0)).toEqual([newer.id, older.id])
  })

  it("judges builds on the seat's view: a build onto a hidden submerged Submarine is blocked, fog or not", () => {
    for (const fog of [false, true]) {
      const s = createGame(coralStrait as MapFile, { fog, startingFunds: 30000 })
      const port = s.properties.find((p) => p.type === "port" && p.owner === 0)!
      const sub = Object.assign(place(s, "SUB", 1, port.col, port.row), { submerged: true })
      expect(unitVisible(s, 0, sub)).toBe(false)
      const c: Command = { c: "build", at: { col: port.col, row: port.row }, type: "CRU" }
      expect(validate(s, 0, c)).toBeNull()
      const funds = s.players[0].funds
      const { state, events } = apply(s, c, idRollsNeeded(s, c) ? [123] : [])
      expect(events).toEqual([{ e: "buildBlocked", at: c.at }])
      expect(state.players[0].funds).toBe(funds)
      expect(state.units.filter((x) => x.owner === 0)).toHaveLength(s.units.filter((x) => x.owner === 0).length)
      expect(eventsFor(s, state, events, 0)).toEqual(events)
      expect(eventsFor(s, state, events, 1)).toEqual(events) // the Submarine's owner learns of it too
    }
  })

  it("ambushes a path into a hidden submerged Submarine without fog instead of refusing it", () => {
    const s = createGame(testMap())
    setTiles(s, "sea", [[3, 3], [4, 3], [5, 3], [6, 3]])
    const cruiser = place(s, "CRU", 0, 3, 3)
    const sub = Object.assign(place(s, "SUB", 1, 5, 3), { submerged: true })
    const c = order(cruiser, [[3, 3], [4, 3], [5, 3], [6, 3]], { a: "wait" })
    expect(validate(s, 0, c)).toBeNull()
    expect(apply(s, c).events).toEqual([
      { e: "moved", unit: cruiser.id, path: [t(3, 3), t(4, 3)] },
      { e: "ambushed", unit: cruiser.id, by: sub.id },
    ])
    // Its tile reads as empty to an attack, as any empty tile does.
    expect(validate(s, 0, order(cruiser, [[3, 3]], { a: "attack", target: t(5, 3) }))).toBe(
      validate(s, 0, order(cruiser, [[3, 3]], { a: "attack", target: t(6, 3) })),
    )
  })

  it("keeps a drop onto a hidden unit aboard", () => {
    const s = fogGame()
    setTiles(s, "woods", [[3, 3]])
    const heli = place(s, "THL", 0, 2, 2)
    const cargo = carry(s, heli, "INF")
    place(s, "INF", 1, 3, 3) // next to (3,2), where the heli ends, but hidden before the move
    const path: [number, number][] = [[2, 2], [3, 2]]
    const action: Action = { a: "unload", drops: [{ unit: cargo.id, to: t(3, 3) }] }
    expect(validate(s, 0, order(heli, path, action))).toBeNull()
    const { state, events } = apply(s, order(heli, path, action))
    expect(events).toEqual([{ e: "moved", unit: heli.id, path: [t(2, 2), t(3, 2)] }])
    expect(findUnit(state, heli.id)!.cargo!.map((c) => c.id)).toEqual([cargo.id])
  })

  it("shows the last known owner of properties outside vision and hides captures and income there", () => {
    let s = fogGame()
    const scout = place(s, "INF", 0, 0, 2)
    const capturer = place(s, "INF", 1, 4, 4) // on the neutral City, distance 5 from seat 0's Infantry
    s.activeSeat = 1
    const before = s
    let r = apply(s, order(capturer, [[4, 4]], { a: "capture" }))
    s = r.state
    expect(eventsFor(before, s, r.events, 1)).toEqual([{ e: "captureProgress", at: t(4, 4), points: 10 }])
    expect(eventsFor(before, s, r.events, 0)).toEqual([])
    const city = (st: GameState, seat: number) => playerView(st, seat).properties.find((p) => p.col === 4 && p.row === 4)!
    expect(city(s, 0)).toEqual({ col: 4, row: 4, type: "city", owner: null, capture: 20 })
    // Seat 0's turn: its income is hidden from seat 1.
    let ended = endTurns(s, 1)
    expect(eventsFor(s, ended.state, ended.events, 1)).toContainEqual({ e: "turnStarted", seat: 0, day: 2, income: null })
    expect(eventsFor(s, ended.state, ended.events, 0)).toContainEqual({ e: "turnStarted", seat: 0, day: 2, income: 2000 })
    s = endTurns(ended.state, 1).state
    const mid = s
    r = apply(s, order(capturer, [[4, 4]], { a: "capture" }))
    s = r.state
    expect(eventsFor(mid, s, r.events, 0)).toEqual([])
    expect(city(s, 1).owner).toBe(1)
    expect(city(s, 0).owner).toBeNull()
    // Moving into view reveals the new owner.
    ended = endTurns(s, 1)
    s = apply(ended.state, order(scout, [[0, 2], [1, 2], [2, 2], [3, 2]], { a: "wait" })).state
    expect(city(s, 0).owner).toBe(1)
  })

  it("shows another seat's move only on the tiles where the unit was seen", () => {
    const s = fogGame()
    place(s, "INF", 0, 1, 3) // of the path below it sees only (2,1)
    const tank = place(s, "LTK", 1, 5, 1)
    s.activeSeat = 1
    const path: [number, number][] = [[5, 1], [4, 1], [3, 1], [2, 1], [3, 0]]
    const { state, events } = apply(s, order(tank, path, { a: "wait" }))
    expect(eventsFor(s, state, events, 0)).toEqual([{ e: "moved", unit: tank.id, path: [t(2, 1)] }])
    expect(eventsFor(s, state, events, 1)).toEqual(events)
    expect(ids(state, 0)).not.toContain(tank.id)
  })
})

describe("three and four players", () => {
  // A 12×12 plains map with an HQ, a Factory, and a City in each corner: seat 0 top left, then clockwise.
  function seatsMap(seats: number): MapFile {
    const corners = [
      [0, 0, 1, 0, 0, 1],
      [11, 0, 10, 0, 11, 1],
      [11, 11, 10, 11, 11, 10],
      [0, 11, 1, 11, 0, 10],
    ]
    const properties: MapFile["properties"] = corners.slice(0, seats).flatMap(([hc, hr, fc, fr, cc, cr], seat) => [
      { col: hc, row: hr, type: "hq" as const, owner: seat },
      { col: fc, row: fr, type: "factory" as const, owner: seat },
      { col: cc, row: cr, type: "city" as const, owner: seat },
    ])
    properties.push({ col: 6, row: 6, type: "city", owner: null })
    const tiles = Array<string>(144).fill("plains")
    for (const p of properties) tiles[p.row * 12 + p.col] = p.type
    return { name: "Corners", width: 12, height: 12, seats, tiles, properties, units: [] }
  }
  const prop = (s: GameState, col: number, row: number) => s.properties.find((p) => p.col === col && p.row === row)!

  it("passes over eliminated seats in turn order, starting a new day each time play passes seat 0", () => {
    let s = createGame(seatsMap(4))
    for (let seat = 0; seat < 4; seat++) place(s, "INF", seat, 5 + (seat % 2), 5 + (seat >> 1))
    const turns: [number, number][] = []
    const step = (command: Command) => {
      const r = apply(s, command)
      s = r.state
      turns.push([s.day, s.activeSeat])
      return r.events
    }
    step({ c: "endTurn" })
    expect(step({ c: "resign" }).slice(0, 2)).toEqual([
      { e: "eliminated", seat: 1, reason: "resign" },
      { e: "turnStarted", seat: 2, day: 1, income: 3000 },
    ])
    expect(prop(s, 11, 0)).toMatchObject({ type: "city", owner: null })
    expect(s.units.map((u) => u.owner)).toEqual([0, 2, 3])
    step({ c: "endTurn" })
    step({ c: "endTurn" })
    step({ c: "resign" }) // seat 0 leaves on day 2
    step({ c: "endTurn" })
    step({ c: "endTurn" })
    const last = step({ c: "resign" }) // seat 2 leaves on day 3, after play passed the empty seat 0
    expect(turns).toEqual([[1, 1], [1, 2], [1, 3], [2, 0], [2, 2], [2, 3], [3, 2], [3, 2]])
    expect(last).toEqual([
      { e: "eliminated", seat: 2, reason: "resign" },
      { e: "matchOver", winner: 3 },
    ])
  })

  it("hands an HQ-captured seat's properties to the capturer, keeps a third seat's capture progress, and plays on", () => {
    let s = createGame(seatsMap(3))
    const capturer = place(s, "INF", 0, 11, 0) // on seat 1's HQ
    const helper = place(s, "INF", 0, 10, 0) // on seat 1's Factory
    const rival = place(s, "INF", 2, 11, 1) // on seat 1's City
    const defender = place(s, "INF", 1, 8, 8)
    for (const [col, row] of [[11, 0], [10, 0], [11, 1]]) prop(s, col, row).capture = 10
    const { state, events } = apply(s, order(capturer, [[11, 0]], { a: "capture" }))
    expect(events).toEqual([
      { e: "captured", at: t(11, 0), seat: 0 },
      { e: "eliminated", seat: 1, reason: "hq", capturer: 0 },
    ])
    s = state
    expect(s.winner).toBeNull()
    expect(findUnit(s, defender.id)).toBeUndefined()
    expect(prop(s, 11, 0)).toMatchObject({ type: "city", owner: 0, capture: 20 })
    expect(prop(s, 10, 0)).toMatchObject({ owner: 0, capture: 20 }) // the capturer's own Infantry stands on it
    expect(prop(s, 11, 1)).toMatchObject({ owner: 0, capture: 10 }) // seat 2's Infantry keeps its progress
    expect(validate(s, 0, order(helper, [[10, 0]], { a: "capture" }))).toMatch(/no enemy or neutral property/)
    s = endTurns(s, 1).state
    expect([s.activeSeat, s.day]).toEqual([2, 1])
    const r = apply(s, order(rival, [[11, 1]], { a: "capture" }))
    expect(r.events).toEqual([{ e: "captured", at: t(11, 1), seat: 2 }])
    expect(endTurns(r.state, 1).state.activeSeat).toBe(0)
  })

  it("routs a seat in a four-player match without ending it, making its properties neutral", () => {
    const s = createGame(seatsMap(4))
    const tank = place(s, "HTK", 0, 5, 5)
    place(s, "INF", 1, 5, 6, 10)
    place(s, "INF", 2, 9, 9)
    place(s, "INF", 3, 2, 9)
    const { state, events } = apply(s, order(tank, [[5, 5]], { a: "attack", target: t(5, 6) }), [0, 0])
    expect(events.map((e) => e.e)).toEqual(["attacked", "destroyed", "eliminated"])
    expect(state.players.map((p) => p.alive)).toEqual([true, false, true, true])
    expect(state.properties.filter((p) => p.col >= 10 && p.row <= 1).map((p) => p.owner)).toEqual([null, null, null])
    expect(endTurns(state, 1).state.activeSeat).toBe(2)
  })

  it("under fog, gives each of four seats only what it sees, and tells every seat of an elimination", () => {
    let s = createGame(seatsMap(4), { fog: true })
    const capturer = place(s, "INF", 0, 11, 0) // on seat 1's HQ, seen by seat 1 only
    place(s, "INF", 1, 10, 1)
    place(s, "INF", 2, 10, 10)
    place(s, "INF", 3, 2, 8)
    prop(s, 11, 0).capture = 10
    // Seat 3 sees nothing near seat 1's corner; seat 2 sees nothing either.
    for (const seat of [2, 3]) expect(playerView(s, seat).units.map((u) => u.owner)).toEqual([seat])
    const before = s
    const r = apply(s, order(capturer, [[11, 0]], { a: "capture" }))
    s = r.state
    const elimination = { e: "eliminated", seat: 1, reason: "hq", capturer: 0 }
    expect(eventsFor(before, s, r.events, 0)).toEqual(r.events)
    expect(eventsFor(before, s, r.events, 1)).toEqual(r.events) // its own HQ was in its sight
    for (const seat of [2, 3]) {
      expect(eventsFor(before, s, r.events, seat)).toEqual([elimination])
      const v = playerView(s, seat)
      expect(v.units.map((u) => u.owner)).toEqual([seat])
      expect(v.players.map((p) => p.alive)).toEqual([true, false, true, true])
      expect(v.players.map((p) => p.funds === null)).toEqual([true, true, seat !== 2, seat !== 3])
      // The elimination is public, so every seat knows where seat 1's properties went, in sight or not.
      expect(v.properties.filter((p) => p.col >= 10 && p.row <= 1).map((p) => [p.type, p.owner])).toEqual([
        ["city", 0],
        ["factory", 0],
        ["city", 0],
      ])
    }
    expect(JSON.stringify(s)).not.toContain('"known":[1')
    // Play passes over seat 1, and seat 2's move far from seat 3 tells seat 3 nothing.
    s = endTurns(s, 1).state
    expect(s.activeSeat).toBe(2)
    const mover = s.units.find((u) => u.owner === 2)!
    const moved = apply(s, order(mover, [[10, 10], [9, 10]], { a: "wait" }))
    expect(eventsFor(s, moved.state, moved.events, 3)).toEqual([])
    expect(eventsFor(s, moved.state, moved.events, 0)).toEqual([])
    expect(eventsFor(s, moved.state, moved.events, 2)).toEqual(moved.events)
  })
})

describe("full roster on Coral Strait", () => {
  const map = coralStrait as MapFile

  it("lets both seats build all 18 units", () => {
    for (const seat of [0, 1]) {
      const s = createGame(map, { startingFunds: 100000 })
      s.activeSeat = seat
      s.players[seat].funds = 100000
      // rules.units also holds the five drone-era units, which the Classic unit set does not build.
      expect(ENABLED_UNITS).toHaveLength(18)
      for (const [id, type] of Object.entries(rules.units)) {
        const at = s.properties.find((p) => p.owner === seat && p.type === type.builtAt)!
        expect(validate(s, seat, { c: "build", at, type: id }), id).toBe(ENABLED_UNITS.includes(id) ? null : `Unit type ${id} is not available`)
      }
    }
  })

  it("has tiles where every attacker in the damage table can stand within range of each of its targets", () => {
    const standable = (moveType: string) =>
      map.tiles.flatMap((id, i) => (rules.terrain[id].moveCost[moveType as "air"] !== undefined ? [t(i % map.width, Math.floor(i / map.width))] : []))
    const missing: string[] = []
    for (const [attacker, row] of Object.entries(rules.damage)) {
      const a = rules.units[attacker]
      const from = standable(a.moveType)
      for (const [defender, values] of Object.entries(row)) {
        if (values[0] === null && values[1] === null) continue
        const to = standable(rules.units[defender].moveType)
        const [min, max] = a.range!
        const ok = from.some((f) => to.some((d) => distance(f, d) >= min && distance(f, d) <= max))
        if (!ok) missing.push(`${attacker}→${defender}`)
      }
    }
    expect(missing).toEqual([])
  })
})

describe("drones and doctrines", () => {
  const doctrineGame = (doctrines = ["conventional", "drone"], extra: Partial<Parameters<typeof createGame>[1]> = {}) =>
    createGame(testMap(), { unitSet: "doctrines", doctrines, ...extra })
  const attack = (unit: Unit, target: Unit): Command => order(unit, [[unit.col, unit.row]], { a: "attack", target: t(target.col, target.row) })

  // The worked examples table in 06-drones-and-doctrines.md: attack 50 is the jammed row.
  it.each([
    ["DTM", "LTK", "plains", 100, 49, 57],
    ["DTM", "LTK", "plains", 50, 24, 32],
    ["BDR", "INF", "city", 100, 42, 48],
    ["NDR", "BSH", "sea", 100, 70, 79],
    ["FLK", "BDR", "woods", 100, 120, 129],
  ])("worked example: %s against %s on %s at attack %i", (attacker, defender, terrain, attackTerm, luck0, luck9) => {
    const a = { type: attacker, hp: 100 }
    const d = { type: defender, hp: 100 }
    expect(combatDamage(a, d, terrain, 0, attackTerm)).toBe(luck0)
    expect(combatDamage(a, d, terrain, 9, attackTerm)).toBe(luck9)
  })

  it("plays the worked examples through apply, with the Jammer, the one-way Naval Drone, and Woods", () => {
    const s = doctrineGame()
    setTiles(s, "sea", [[1, 5], [2, 5]])
    setTiles(s, "woods", [[5, 1]])
    const team = place(s, "DTM", 0, 1, 3)
    const tank = place(s, "LTK", 1, 4, 3) // distance 3, plains
    const navy = place(s, "NDR", 0, 1, 5)
    const battleship = place(s, "BSH", 1, 2, 5)
    const flak = place(s, "FLK", 0, 4, 1)
    const bomber = place(s, "BDR", 1, 5, 1) // over Woods
    const rolls = [0, 0]
    expect(apply(s, attack(team, tank), rolls).events[0]).toMatchObject({ damage: 49 })
    expect(apply(s, attack(flak, bomber), rolls).events[0]).toMatchObject({ damage: 120, hp: 0 })
    const strike = apply(s, attack(navy, battleship), [9, 9])
    expect(strike.events).toEqual([
      { e: "attacked", attacker: navy.id, defender: battleship.id, damage: 79, hp: 21, counter: false },
      { e: "destroyed", unit: navy.id },
    ])
    expect(findUnit(strike.state, navy.id)).toBeUndefined()
    // The Jammer of the target's owner, 2 hexes from the target, halves the attack term.
    place(s, "JAM", 1, 6, 3)
    expect(apply(s, attack(team, tank), rolls).events[0]).toMatchObject({ damage: 24 })
    expect(apply(s, attack(team, tank), [9, 0]).events[0]).toMatchObject({ damage: 32 })
  })

  it("jams only jammable attackers, only near the target owner's Jammer, and does not stack", () => {
    const s = doctrineGame()
    const team = place(s, "DTM", 0, 1, 3)
    const artillery = place(s, "ART", 0, 2, 2)
    const tank = place(s, "LTK", 1, 4, 3)
    const hit = (st: GameState, unit: Unit) => (apply(st, attack(unit, tank), [0, 0]).events[0] as { damage: number }).damage
    const far = place(s, "JAM", 1, 7, 3) // distance 3: out of radius
    expect(distance(far, tank)).toBe(3)
    expect(hit(s, team)).toBe(49)
    place(s, "JAM", 0, 5, 3) // the attacker's own Jammer next to the target does nothing
    expect(hit(s, team)).toBe(49)
    place(s, "JAM", 1, 6, 3)
    place(s, "JAM", 1, 4, 2)
    expect(hit(s, team)).toBe(24) // two Jammers: still 50, not 25
    expect(distance(artillery, tank)).toBe(3)
    expect(hit(s, artillery)).toBe(63) // Artillery is not jammable: 70 base on plains
  })

  it("jams a Bomber Drone's counterattack on a unit next to that unit's owner's Jammer", () => {
    const s = doctrineGame()
    const inf = place(s, "INF", 0, 2, 5)
    const bomber = place(s, "BDR", 1, 3, 5)
    // Infantry hits the Bomber Drone for 30 (air: no stars), leaving it at 7 shown HP; it fires back with base 60.
    const counter = (st: GameState) => apply(st, attack(inf, bomber), [0, 0]).events[1]
    expect(counter(s)).toMatchObject({ attacker: bomber.id, counter: true, damage: 37 })
    place(s, "JAM", 0, 1, 5)
    expect(counter(s)).toMatchObject({ attacker: bomber.id, counter: true, damage: 18 })
    expect(damagePreview(s, inf, inf, bomber)!.counter).toEqual({ min: 18, max: 24 })
  })

  it("previews the unjammed value under fog when the Jammer is hidden, while the attack is jammed", () => {
    const s = doctrineGame(undefined, { fog: true })
    const team = place(s, "DTM", 0, 1, 3)
    place(s, "INF", 0, 3, 2) // spotter: sees the tank, not the Jammer
    const tank = place(s, "LTK", 1, 4, 3)
    const jammer = place(s, "JAM", 1, 6, 3)
    const view = playerView(s, 0)
    expect(view.units.map((u) => u.id)).toContain(tank.id)
    expect(view.units.map((u) => u.id)).not.toContain(jammer.id)
    expect(damagePreview(view, team, team, tank)).toMatchObject({ min: 49, max: 57, counter: null })
    const before = s
    const { state, events } = apply(s, attack(team, tank), [0, 0])
    expect(events).toEqual([{ e: "attacked", attacker: team.id, defender: tank.id, damage: 24, hp: 76, counter: false }])
    // Nothing the attacker receives names or shows the Jammer.
    const seen = eventsFor(before, state, events, 0)
    expect(seen.some((e) => Object.values(e).includes(jammer.id))).toBe(false)
    expect(playerView(state, 0).units.map((u) => u.id)).not.toContain(jammer.id)
    // Once the attacker sees the Jammer, the preview shows the jammed value.
    place(s, "RDR", 0, 4, 1)
    expect(damagePreview(playerView(s, 0), team, team, tank)).toMatchObject({ min: 24, max: 32 })
  })

  it("removes a Naval Drone after its attack, routing its owner only if it was the last unit, and never counterattacks with one", () => {
    const s = doctrineGame()
    setTiles(s, "sea", [[2, 3], [3, 3], [4, 3], [5, 3]])
    const navy = place(s, "NDR", 0, 2, 3)
    const cruiser = place(s, "CRU", 1, 3, 3)
    const last = apply(s, attack(navy, cruiser), [0, 0])
    expect(last.events.map((e) => e.e)).toEqual(["attacked", "destroyed", "eliminated", "matchOver"])
    expect(last.events).toContainEqual({ e: "eliminated", seat: 0, reason: "rout" })
    place(s, "INF", 0, 0, 6)
    const more = apply(s, attack(navy, cruiser), [0, 0])
    expect(more.events).toEqual([
      { e: "attacked", attacker: navy.id, defender: cruiser.id, damage: 35, hp: 65, counter: false },
      { e: "destroyed", unit: navy.id },
    ])
    expect(more.state.players[0].alive).toBe(true)
    // Attacked by the Cruiser, the Naval Drone does not fire back, and the preview says so.
    const t1 = { ...s, activeSeat: 1 }
    expect(damagePreview(t1, cruiser, cruiser, navy)!.counter).toBeNull()
    expect(apply(t1, attack(cruiser, navy), [0, 0]).events.map((e) => e.e)).toEqual(["attacked"])
  })

  it("lets the Naval Drone attack a submerged Submarine", () => {
    const s = doctrineGame()
    setTiles(s, "sea", [[2, 3], [3, 3]])
    const navy = place(s, "NDR", 0, 2, 3)
    const team = place(s, "DTM", 0, 0, 3)
    const sub = place(s, "SUB", 1, 3, 3)
    sub.submerged = true
    expect(attackTargets(s, navy, navy, false)).toEqual([sub])
    expect(attackTargets(s, team, team, false)).toEqual([])
    expect(apply(s, attack(navy, sub), [0, 0]).events[0]).toMatchObject({ defender: sub.id, damage: 70 })
  })

  it("keeps drones off other players' properties but lets them cross them and land on neutral or own ones", () => {
    const s = doctrineGame()
    s.properties.find((p) => p.col === 4 && p.row === 4)!.owner = 1
    const drone = place(s, "RDR", 0, 4, 3)
    expect(validate(s, 0, order(drone, [[4, 3], [4, 4]], { a: "wait" }))).toBe("Recon Drone cannot end its move on another player's property")
    expect(validate(s, 0, order(drone, [[4, 3], [4, 4], [4, 5]], { a: "wait" }))).toBeNull()
    expect(validate(s, 0, order(drone, [[4, 3], [5, 4], [5, 5], [5, 6], [5, 7]], { a: "wait" }))).toMatch(/another player's property/) // seat 1's Factory
    expect(reachable(s, drone).has(4 * 8 + 4)).toBe(true)
    expect(canEndOn(s, drone, t(4, 4))).toBe(false)
    s.properties.find((p) => p.col === 4 && p.row === 4)!.owner = null
    expect(validate(s, 0, order(drone, [[4, 3], [4, 4]], { a: "wait" }))).toBeNull()
    // A Drone Team is a foot unit, not drone class, but cannot capture.
    s.properties.find((p) => p.col === 4 && p.row === 4)!.owner = 1
    const team = place(s, "DTM", 0, 3, 4)
    expect(validate(s, 0, order(team, [[3, 4], [4, 4]], { a: "wait" }))).toBeNull()
    expect(validate(s, 0, order(team, [[3, 4], [4, 4]], { a: "capture" }))).toBe("Drone Team cannot capture")
  })

  it("stops a drone sent under fog onto a property that changed hands out of sight before it, without its action", () => {
    const s = doctrineGame(undefined, { fog: true })
    const city = s.properties.find((p) => p.col === 4 && p.row === 4)!
    city.owner = 1
    city.known = [null, 1]
    const drone = place(s, "RDR", 0, 0, 0)
    const view = playerView(s, 0)
    expect(propertyAt(view, t(4, 4))!.owner).toBeNull()
    const path = pathTo(view, reachable(view, drone), t(4, 4))!
    const command: Command = { c: "order", unit: drone.id, path, action: { a: "wait" } }
    expect(validate(s, 0, command)).toBeNull()
    const { state, events } = apply(s, command)
    const moved = findUnit(state, drone.id)!
    expect(events).toEqual([{ e: "moved", unit: drone.id, path: path.slice(0, -1) }])
    expect(t(moved.col, moved.row)).toEqual(path.at(-2))
    expect(moved.ready).toBe(false)
    expect(propertyAt(playerView(state, 0), t(4, 4))!.owner).toBe(1) // now seen
  })

  it("repairs and resupplies drones on owned HQs, Cities, and Factories, burns 5 fuel a day elsewhere, and crashes them at 0", () => {
    let s = doctrineGame(["drone", "drone"])
    const onHq = place(s, "RDR", 0, 0, 0, 50)
    onHq.fuel = 3
    const out = place(s, "BDR", 0, 3, 3)
    out.ammo = 1
    const dying = place(s, "RDR", 0, 5, 3)
    dying.fuel = 5
    const truck = place(s, "SUP", 0, 3, 4)
    expect(distance(truck, out)).toBe(1)
    const { state, events } = endTurns(s, 2)
    s = state
    expect(findUnit(s, onHq.id)).toMatchObject({ hp: 70, fuel: 30 }) // serviced, so no upkeep
    expect(findUnit(s, out.id)).toMatchObject({ fuel: 25, ammo: 3 }) // resupplied by the truck, then upkeep
    expect(findUnit(s, dying.id)).toBeUndefined()
    expect(events).toContainEqual({ e: "destroyed", unit: dying.id, reason: "fuel" })
    // No transport carries a drone.
    const heli = place(s, "THL", 0, 2, 2)
    expect(canLoad(findUnit(s, out.id)!, heli)).toBe(false)
  })

  it("shows what a Recon Drone sees under fog and lets indirect units fire at it, and never hides drones in Woods", () => {
    const s = createGame(testMap(), { fog: true, unitSet: "doctrines", doctrines: ["drone", "conventional"] })
    setTiles(s, "woods", [[4, 3]])
    const artillery = place(s, "ART", 0, 1, 3) // vision 1
    const target = place(s, "INF", 1, 3, 3) // distance 2
    const bomber = place(s, "BDR", 1, 4, 3) // distance 3, Woods
    expect(attackTargets(playerView(s, 0), artillery, artillery, false)).toEqual([])
    place(s, "RDR", 0, 1, 6)
    const view = playerView(s, 0)
    expect(view.units.map((u) => u.id)).toEqual(expect.arrayContaining([target.id, bomber.id]))
    expect(attackTargets(view, artillery, artillery, false).map((u) => u.id)).toEqual([target.id]) // ART has no value against BDR
  })

  it("limits building to each seat's doctrine, keeps pre-deployed units usable, and validates the setting", () => {
    const s = doctrineGame()
    s.players[0].funds = 50000
    const can = (seat: number, type: string, at: Tile) => validate({ ...s, activeSeat: seat, players: s.players.map((p) => ({ ...p, funds: 50000 })) }, seat, { c: "build", at, type })
    expect(buildableUnits(s, 0)).toHaveLength(20)
    expect(buildableUnits(s, 1)).toHaveLength(15)
    expect(can(0, "HTK", t(2, 0))).toBeNull()
    expect(can(0, "RDR", t(2, 0))).toBeNull()
    expect(can(0, "DTM", t(2, 0))).toBe("Unit type DTM is not available")
    expect(can(1, "DTM", t(5, 7))).toBeNull()
    expect(can(1, "HTK", t(5, 7))).toBe("Unit type HTK is not available")
    const built = apply(s, { c: "build", at: t(2, 0), type: "JAM" })
    expect(built.events).toContainEqual(expect.objectContaining({ e: "built", type: "JAM", cost: 6000 }))
    // A doctrine limits building only: a pre-deployed Heavy Tank of the Drone seat still moves.
    const preset = createGame(testMap({ units: [{ col: 6, row: 6, type: "HTK", owner: 1 }] }), { unitSet: "doctrines", doctrines: ["conventional", "drone"] })
    const htk = preset.units[0]
    expect(validate(apply(preset, { c: "endTurn" }).state, 1, order(htk, [[6, 6], [5, 6]], { a: "wait" }))).toBeNull()
    expect(() => createGame(testMap(), { unitSet: "doctrines", doctrines: ["drone"] })).toThrow(/each of the 2 seats/)
    expect(() => createGame(testMap(), { unitSet: "doctrines", doctrines: ["drone", "rebels"] })).toThrow(/each of the 2 seats/)
    expect(() => createGame(testMap(), { doctrines: ["drone", "drone"] })).toThrow(/Doctrines unit set/)
    expect(validateUnitSet({ unitSet: "classic" }, 2)).toBeNull()
    // Without the new settings, a match is created exactly as before milestone 5.
    expect(Object.keys(createGame(testMap()).settings).sort()).toEqual(["fog", "fundsPerProperty", "luck", "startingFunds", "unitCap"])
    const classic = createGame(testMap(), { startingFunds: 50000 })
    expect(validate(classic, 0, { c: "build", at: t(2, 0), type: "RDR" })).toBe("Unit type RDR is not available")
  })
})
