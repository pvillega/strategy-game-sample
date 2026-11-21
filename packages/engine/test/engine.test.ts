import { describe, expect, it } from "vitest"
import twinRivers from "../../../maps/twin-rivers.json"
import coralStrait from "../../../maps/coral-strait.json"
import type { Action, Command, Tile } from "@game/protocol"
import {
  apply,
  attackTargets,
  combatDamage,
  createGame,
  distance,
  findUnit,
  neighbours,
  pixelToTile,
  rules,
  tileToPixel,
  unitCount,
  unitVisible,
  validate,
  validateMap,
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
  const unit: Unit = { id: s.nextUnitId++, type, owner, col, row, hp, fuel: rules.units[type].fuel, ammo: rules.units[type].ammo, ready: true }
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

describe("maps", () => {
  it("accepts the built-in maps", () => {
    expect(validateMap(twinRivers as MapFile)).toEqual([])
    expect(validateMap(coralStrait as MapFile)).toEqual([])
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

describe("full roster on Coral Strait", () => {
  const map = coralStrait as MapFile

  it("lets both seats build all 18 units", () => {
    for (const seat of [0, 1]) {
      const s = createGame(map, { startingFunds: 100000 })
      s.activeSeat = seat
      s.players[seat].funds = 100000
      expect(Object.keys(rules.units)).toHaveLength(18)
      for (const [id, type] of Object.entries(rules.units)) {
        const at = s.properties.find((p) => p.owner === seat && p.type === type.builtAt)!
        expect(validate(s, seat, { c: "build", at, type: id }), id).toBeNull()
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
