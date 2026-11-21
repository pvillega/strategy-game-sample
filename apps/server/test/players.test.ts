// Milestone 6 online: matches with three and four seats in Miniflare. Turn order passes over eliminated
// seats, the deadline forfeits one seat without ending the match, an HQ capture under fog tells third
// seats only of the elimination, and the replay is served only once the match is over.
import { exports } from "cloudflare:workers"
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import type { ReplayResponse } from "@game/protocol"
import { apply, type GameState } from "@game/engine"
import { createMatch, editState, seat, stub } from "./helpers"

/** Moves the stored deadline into the past and fires the alarm, as if the turn had timed out. */
async function expire(matchId: string) {
  await runInDurableObject(stub(matchId), (_, state) => {
    const m = JSON.parse(state.storage.sql.exec("SELECT data FROM match").one().data as string)
    m.deadline = Date.now() - 1
    state.storage.sql.exec("UPDATE match SET data = ?", JSON.stringify(m))
  })
  await evictDurableObject(stub(matchId))
  expect(await runDurableObjectAlarm(stub(matchId))).toBe(true)
}

const snapshot = (matchId: string) =>
  runInDurableObject(stub(matchId), (_, st) => JSON.parse(st.storage.sql.exec("SELECT state FROM snapshot").one().state as string) as GameState)

/** Every state of the match, replayed from the replay's start through its log. */
function replay(r: ReplayResponse<GameState>): GameState[] {
  const states = [r.start]
  for (const e of r.log) states.push(apply(states.at(-1)!, e.command, e.rolls).state)
  return states
}

describe("three and four seats online", () => {
  it("forfeits one of three seats at its second missed deadline, plays on, and skips it in turn order", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", map: "Tri Valley", turnSeconds: 180 })
    expect(tokens).toHaveLength(3)
    const green = await seat(matchId, tokens[2])
    expect(green.welcome.match.misses).toEqual([0, 0, 0])
    expect(await green.c.next("presence")).toEqual({ t: "presence", connected: [false, false, true] })

    const turn = async () => {
      const ev = await green.c.next("events")
      const started = ev.events.filter((e) => e.e === "turnStarted")
      return { ev, started: started.map((e) => e.e === "turnStarted" && [e.day, e.seat]) }
    }
    await expire(matchId) // Red misses once
    expect((await turn()).started).toEqual([[1, 1]])
    await expire(matchId) // Blue misses once
    expect((await turn()).started).toEqual([[1, 2]])
    green.c.command(1, { c: "endTurn" })
    expect((await turn()).started).toEqual([[2, 0]])
    await expire(matchId) // Red's second miss in a row: a forfeit, and the match goes on with Blue
    const forfeit = await turn()
    expect(forfeit.ev.events.slice(0, 2)).toEqual([
      { e: "eliminated", seat: 0, reason: "resign" },
      { e: "turnStarted", seat: 1, day: 2, income: 4000 },
    ])
    expect(forfeit.ev.match.misses).toEqual([2, 1, 0])
    expect(forfeit.ev.match.deadline! - forfeit.ev.match.now).toBeGreaterThan(170_000)
    expect(forfeit.ev.view.players.map((p) => p.alive)).toEqual([false, true, true])
    expect(forfeit.ev.view.winner).toBeNull()
    expect(forfeit.ev.view.properties.filter((p) => p.col <= 2 && p.row >= 8 && p.row <= 12).map((p) => [p.type, p.owner])).toEqual([
      ["factory", null],
      ["city", null],
      ["city", null],
      ["factory", null],
    ])

    const blue = await seat(matchId, tokens[1])
    blue.c.command(1, { c: "endTurn" }) // Blue ends its turn itself, which clears its miss
    expect((await turn()).ev.match.misses).toEqual([2, 0, 0])
    green.c.command(2, { c: "endTurn" })
    expect((await turn()).started).toEqual([[3, 1]]) // day 3 starts with Blue, passing the empty Red seat
    const red = await seat(matchId, tokens[0])
    red.c.command(1, { c: "endTurn" })
    expect((await red.c.next("rejected")).reason).toBe("It is not your turn")

    // Replays are refused while the match runs; once it is over, the log replays it exactly. The body is
    // read so the request ends before the room is evicted again.
    const early = await exports.default.fetch(`https://game/api/matches/${matchId}/replay`)
    expect([early.status, await early.json()]).toEqual([400, { error: "The replay is available once the match is over" }])
    await expire(matchId) // Blue misses once
    await turn()
    green.c.command(3, { c: "resign" })
    const over = await turn()
    expect(over.ev.events).toEqual([
      { e: "eliminated", seat: 2, reason: "resign" },
      { e: "matchOver", winner: 1 },
    ])
    expect(over.ev.match.deadline).toBeNull()
    const res = await exports.default.fetch(`https://game/api/matches/${matchId}/replay`)
    expect(res.status).toBe(200)
    const r = (await res.json()) as ReplayResponse<GameState>
    expect(r.type).toBe("live")
    expect(r.log.map((e) => [e.seat, e.command.c, e.auto])).toEqual([
      [0, "endTurn", true],
      [1, "endTurn", true],
      [2, "endTurn", false],
      [0, "resign", true],
      [1, "endTurn", false],
      [2, "endTurn", false],
      [1, "endTurn", true],
      [2, "resign", false],
    ])
    expect(replay(r).at(-1)).toEqual(await snapshot(matchId))
  })

  it("tells third seats of an HQ capture under fog only that the seat is eliminated, and where its properties went", async () => {
    const { matchId, tokens } = await createMatch({ type: "byTurn", map: "Tri Valley", fog: true })
    // A Red Infantry on Blue's HQ (14,2) with 10 capture points left; Blue's Infantry stands at (13,4).
    const setUp = (s: GameState) => {
      s.units.push({ id: 500, type: "INF", owner: 0, col: 14, row: 2, hp: 100, fuel: 99, ammo: null, ready: true })
      s.players[0].hadUnit = true
      s.properties.find((p) => p.col === 14 && p.row === 2)!.capture = 10
    }
    await editState(matchId, setUp)
    const clients = await Promise.all(tokens.map((t) => seat(matchId, t)))
    const [red, blue, green] = clients
    expect(green.welcome.view.units.map((u) => u.owner)).toEqual([2])
    expect(green.welcome.view.players.map((p) => p.funds === null)).toEqual([true, true, false])

    red.c.command(1, { c: "order", unit: 500, path: [{ col: 14, row: 2 }], action: { a: "capture" } })
    const elimination = { e: "eliminated", seat: 1, reason: "hq", capturer: 0 }
    const r = await red.c.next("events")
    expect(r.events).toEqual([{ e: "captured", at: { col: 14, row: 2 }, seat: 0 }, elimination])
    expect((await blue.c.next("events")).events).toEqual(r.events)
    const g = await green.c.next("events")
    expect(g.events).toEqual([elimination])
    expect(g.seq).toBeNull()
    expect(g.view.units.map((u) => u.owner)).toEqual([2])
    // Blue's former properties show Red as their owner to Green, out of sight as they are.
    expect(g.view.properties.filter((p) => p.row <= 3 && p.col >= 12).map((p) => [p.type, p.owner])).toEqual([
      ["factory", 0],
      ["city", 0],
      ["city", 0],
      ["factory", 0],
    ])

    // Red's next order, far from Green, sends Green nothing. A refused probe then shows the queue is empty.
    red.c.command(2, { c: "build", at: { col: 2, row: 8 }, type: "INF" })
    expect((await red.c.next("events", "rejected")).t).toBe("events")
    green.c.command(3, { c: "endTurn" })
    expect((await green.c.next("events", "rejected")).t).toBe("rejected")
    red.c.command(4, { c: "endTurn" })
    const turn = await green.c.next("events")
    expect(turn.events.find((e) => e.e === "turnStarted")).toEqual({ e: "turnStarted", seat: 2, day: 1, income: 4000 })

    // Stats and replay of a fog match stay hidden until it is over; then the replay matches the room's state.
    for (const path of ["stats", "replay"]) {
      const res = await exports.default.fetch(`https://game/api/matches/${matchId}/${path}`)
      expect(res.status).toBe(400)
      await res.json()
    }
    green.c.command(5, { c: "build", at: { col: 15, row: 17 }, type: "INF" })
    await green.c.next("events")
    green.c.command(6, { c: "resign" })
    const over = await green.c.next("events")
    expect(over.events.at(-1)).toEqual({ e: "matchOver", winner: 0 })
    const res = await exports.default.fetch(`https://game/api/matches/${matchId}/replay`)
    const r6 = (await res.json()) as ReplayResponse<GameState>
    setUp(r6.start) // the room's start state predates the test's edit of the snapshot
    const replayed = replay(r6)
    expect(replayed.at(-1)).toEqual(await snapshot(matchId))
  })

  it("seats four players, each with its own view, and reports presence for all four", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", map: "Four Corners", fog: true })
    expect(tokens).toHaveLength(4)
    const clients = []
    for (const t of tokens) clients.push(await seat(matchId, t))
    for (const [i, { welcome }] of clients.entries()) {
      expect(welcome.seat).toBe(i)
      expect(welcome.view.players).toHaveLength(4)
      expect(welcome.match.misses).toEqual([0, 0, 0, 0])
      // Each seat sees only its own pre-deployed Infantry: seat k of 4 starts with round(2k / 4).
      expect(welcome.view.units.map((u) => u.owner)).toEqual(Array([0, 1, 1, 2][i]).fill(i))
    }
    const last = clients[3].c
    let presence = await last.next("presence")
    while (presence.connected.includes(false)) presence = await last.next("presence")
    expect(presence.connected).toEqual([true, true, true, true])
  })
})
