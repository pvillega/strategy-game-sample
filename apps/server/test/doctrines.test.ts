// Milestone 5 online: a doctrine match under fog in Miniflare. Red (Drone doctrine) spots with a Recon
// Drone and fires its Drone Team at a Blue tank next to a Jammer Red cannot see; Blue (Conventional)
// flies its own Recon Drone past Red. Every message is checked against the full state replayed from the
// room's log, with a vision rule restated here from 02-game-rules.md and 06-drones-and-doctrines.md.
import { exports } from "cloudflare:workers"
import { runInDurableObject } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import type { Command, Tile } from "@game/protocol"
import { apply, createGame, distance, pathTo, reachable, rules, type GameState, type MapFile, type Unit } from "@game/engine"
import twinRivers from "../../../maps/twin-rivers.json"
import { createMatch, editState, seat, stub, type Msg } from "./helpers"

const SETTINGS = { fog: true, unitSet: "doctrines" as const, doctrines: ["drone", "conventional"] }
const JAMMER_ID = 7777

// Units placed on Twin Rivers before the first command; ids under fog are arbitrary, so any ids do.
const PLACED: Unit[] = [
  { id: 101, type: "RDR", owner: 0, col: 8, row: 1, hp: 100, fuel: 30, ammo: null, ready: true },
  { id: 102, type: "DTM", owner: 0, col: 8, row: 4, hp: 100, fuel: 99, ammo: 4, ready: true },
  { id: 201, type: "LTK", owner: 1, col: 11, row: 4, hp: 100, fuel: 60, ammo: 8, ready: true },
  { id: JAMMER_ID, type: "JAM", owner: 1, col: 13, row: 4, hp: 100, fuel: 50, ammo: null, ready: true },
  { id: 202, type: "RDR", owner: 1, col: 13, row: 9, hp: 100, fuel: 30, ammo: null, ready: true },
]
const setUp = (s: GameState) => {
  s.units.push(...structuredClone(PLACED))
  s.players.forEach((p) => (p.hadUnit = true))
  s.settings.luck = false
}

// ---- Vision, restated: drones fly, so like Helis and Planes they are never hidden by Woods or Reef ----
const tileId = (s: GameState, t: Tile) => s.tiles[t.row * s.width + t.col]
const flies = (u: Unit) => ["heli", "plane", "drone"].includes(rules.units[u.type].class)
function maySee(s: GameState, seat: number, unit: Unit): boolean {
  if (unit.owner === seat) return true
  const adjacent = s.units.some((u) => u.owner === seat && distance(u, unit) === 1)
  if (unit.submerged || (["woods", "reef"].includes(tileId(s, unit)) && !flies(unit))) return adjacent
  const range = (u: Unit) => rules.units[u.type].vision + (rules.units[u.type].class === "foot" && tileId(s, u) === "mountain" ? 3 : 0)
  return (
    s.units.some((u) => u.owner === seat && distance(u, unit) <= range(u)) ||
    s.properties.some((p) => p.owner === seat && p.col === unit.col && p.row === unit.row)
  )
}

describe("doctrines online", () => {
  it("validates the unit set at match creation and keeps Classic matches as before", async () => {
    const post = (body: object) => exports.default.fetch("https://game/api/matches", { method: "POST", body: JSON.stringify({ type: "live", map: "Twin Rivers", ...body }) })
    for (const [body, error] of [
      [{ unitSet: "doctrines", doctrines: ["drone"] }, "doctrines must give each of the 2 seats one of conventional, drone"],
      [{ unitSet: "doctrines", doctrines: ["drone", "air force"] }, "doctrines must give each of the 2 seats one of conventional, drone"],
      [{ unitSet: "drones" }, "unitSet must be one of classic, doctrines"],
      [{ doctrines: ["drone", "drone"] }, "doctrines need the Doctrines unit set"],
    ] as const) {
      const res = await post(body)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error })
    }
    const { matchId } = await createMatch({ type: "live" })
    const settings = await runInDurableObject(stub(matchId), (_, st) => JSON.parse(st.storage.sql.exec("SELECT state FROM snapshot").one().state as string).settings)
    expect(settings).toEqual({ fundsPerProperty: 1000, startingFunds: 0, luck: true, unitCap: 50, fog: false })
  })

  it("limits builds by doctrine and leaks nothing hidden through drone actions under fog", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", ...SETTINGS })
    await editState(matchId, setUp)
    const red = await seat(matchId, tokens[0])
    const blue = await seat(matchId, tokens[1])
    expect(red.welcome.view.settings).toMatchObject({ unitSet: "doctrines", doctrines: ["drone", "conventional"] })
    const clients = [red.c, blue.c]
    const views = [red.welcome.view, blue.welcome.view]
    const received: { msg: Msg; step: number }[][] = [[{ msg: red.welcome, step: 0 }], [{ msg: blue.welcome, step: 0 }]]
    let step = 0
    let id = 1
    /** Sends a command for the active seat, then waits for everything both seats were sent for it. */
    const play = async (active: number, command: Command) => {
      clients[active].command(id++, command)
      const reply = await clients[active].next("events", "rejected")
      if (reply.t === "rejected") return reply.reason
      step++
      received[active].push({ msg: reply, step })
      views[active] = reply.view
      const other = 1 - active
      clients[other].command(id++, { c: "build", at: { col: -1, row: -1 }, type: "INF" })
      for (;;) {
        const m = await clients[other].next("events", "rejected")
        if (m.t === "rejected") break
        received[other].push({ msg: m, step })
        views[other] = m.view
      }
      return reply
    }

    // Red's Recon Drone sees Blue's tank 4 hexes away but not the Jammer 6 away.
    expect(views[0].units.map((u) => u.id)).toContain(201)
    expect(views[0].units.map((u) => u.id)).not.toContain(JAMMER_ID)
    // The Drone Team's attack is jammed: 50 base, attack 50, Light Tank on plains, luck off.
    const shot = await play(0, { c: "order", unit: 102, path: [{ col: 8, row: 4 }], action: { a: "attack", target: { col: 11, row: 4 } } })
    expect(typeof shot !== "string" && shot.events).toEqual([{ e: "attacked", attacker: 102, defender: 201, damage: 22, hp: 78, counter: false }])
    // The Recon Drone lands on a neutral City, and Red builds only its doctrine's units.
    expect(await play(0, { c: "order", unit: 101, path: [{ col: 8, row: 1 }, { col: 7, row: 1 }], action: { a: "wait" } })).not.toBeTypeOf("string")
    expect(await play(0, { c: "build", at: { col: 5, row: 2 }, type: "HTK" })).toBe("Unit type HTK is not available")
    expect(await play(0, { c: "build", at: { col: 2, row: 1 }, type: "INF" })).not.toBeTypeOf("string")
    // Red has 3,000 after Day 1 income and the Infantry: enough for a Recon Drone, not a Drone Team.
    expect(await play(0, { c: "build", at: { col: 5, row: 2 }, type: "DTM" })).toBe("Not enough funds")
    expect(await play(0, { c: "build", at: { col: 5, row: 2 }, type: "RDR" })).not.toBeTypeOf("string")
    await play(0, { c: "endTurn" })

    // Blue cannot build Drone Teams; its Recon Drone flies past Red, seen by Red only where Red's units see it.
    expect(await play(1, { c: "build", at: { col: 12, row: 11 }, type: "DTM" })).toBe("Unit type DTM is not available")
    const drone = views[1].units.find((u) => u.id === 202)!
    const reach = reachable(views[1], drone)
    const path = pathTo(views[1], reach, { col: 10, row: 6 })!
    expect(path.length).toBeGreaterThan(3)
    const flight = await play(1, { c: "order", unit: 202, path, action: { a: "wait" } })
    expect(flight).not.toBeTypeOf("string")
    const redFlight = received[0].at(-1)!
    expect(redFlight.step).toBe(step)
    const shown = redFlight.msg.t === "events" ? redFlight.msg.events.find((e) => e.e === "moved") : undefined
    expect(shown && shown.e === "moved" && shown.path.length).toBeLessThan(path.length)
    expect(await play(1, { c: "build", at: { col: 12, row: 11 }, type: "RDR" })).not.toBeTypeOf("string")
    await play(1, { c: "endTurn" })

    // Replay the log from the same start and check every message against the full state it answers.
    const log = await runInDurableObject(stub(matchId), (_, st) => st.storage.sql.exec("SELECT command, rolls FROM log ORDER BY seq").toArray())
    expect(log).toHaveLength(step)
    const start = createGame(twinRivers as MapFile, SETTINGS)
    setUp(start)
    const states = [start]
    for (const row of log) states.push(apply(states.at(-1)!, JSON.parse(row.command as string), JSON.parse(row.rolls as string)).state)
    const snapshot = await runInDurableObject(stub(matchId), (_, st) => JSON.parse(st.storage.sql.exec("SELECT state FROM snapshot").one().state as string))
    expect(snapshot).toEqual(states.at(-1))

    const problems: string[] = []
    let enemySightings = 0
    received.forEach((msgs, s) => {
      for (const { msg, step: k } of msgs) {
        if (msg.t !== "welcome" && msg.t !== "events") continue
        const full = states[k]
        if (msg.seq !== null) problems.push(`seat ${s}, step ${k}: carries a seq`)
        msg.view.players.forEach((p, i) => i !== s && p.funds !== null && problems.push(`seat ${s}, step ${k}: shows seat ${i}'s funds`))
        for (const u of msg.view.units) {
          if (u.owner === s) continue
          enemySightings++
          const real = full.units.find((r) => r.id === u.id)
          if (!real || !maySee(full, s, real)) problems.push(`seat ${s}, step ${k}: view shows hidden ${u.type} ${u.id}`)
        }
        for (const real of full.units) {
          if (real.owner !== s && maySee(full, s, real) && !msg.view.units.some((u) => u.id === real.id)) problems.push(`seat ${s}, step ${k}: visible ${real.type} ${real.id} missing`)
        }
        // Red never sees the Jammer in this match, so no message to Red names its id anywhere.
        if (s === 0 && new RegExp(`\\b${JAMMER_ID}\\b`).test(JSON.stringify(msg))) problems.push(`seat 0, step ${k}: names the hidden Jammer`)
      }
    })
    expect(problems).toEqual([])
    expect(enemySightings).toBeGreaterThan(0)
    expect(states.at(-1)!.units.some((u) => u.id === JAMMER_ID && !maySee(states.at(-1)!, 0, u))).toBe(true)
  })
})
