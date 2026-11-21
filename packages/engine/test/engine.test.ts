import { describe, expect, it } from "vitest"
import twinRivers from "../../../maps/twin-rivers.json"
import type { Command } from "@game/protocol"
import {
  apply,
  combatDamage,
  createGame,
  distance,
  neighbours,
  pixelToTile,
  rules,
  tileToPixel,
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
  const unit = { id: s.nextUnitId++, type, owner, col, row, hp, fuel: 99, ammo: rules.units[type].ammo, ready: true }
  s.units.push(unit)
  s.players[owner].hadUnit = true
  return unit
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
  it("accepts the built-in map", () => {
    expect(validateMap(twinRivers as MapFile)).toEqual([])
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
    expect(build("FTR")).toMatch(/not available/)
    expect(validate(s, 0, { c: "build", at: { col: 5, row: 7 }, type: "INF" })).toMatch(/own/)
    const { state } = apply(s, { c: "build", at: { col: 2, row: 0 }, type: "INF" })
    expect(state.units[0]).toMatchObject({ type: "INF", owner: 0, hp: 100, ready: false })
    expect(state.players[0].funds).toBe(1000)
  })
})
