// Runs the Worker and MatchRoom in the Workers runtime (Miniflare), talking to it over real WebSockets.
import { env, exports } from "cloudflare:workers"
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import type { Command, CreateMatchResponse, ServerMessage } from "@game/protocol"
import type { GameState } from "@game/engine"

type Msg = ServerMessage<GameState>

/** Creates a match, on Twin Rivers unless `body` names another map. */
async function createMatch(body: object = { type: "live" }): Promise<CreateMatchResponse> {
  const res = await exports.default.fetch("https://game/api/matches", { method: "POST", body: JSON.stringify({ map: "Twin Rivers", ...body }) })
  expect(res.status).toBe(201)
  return res.json()
}

const stub = (matchId: string) => env.MATCH_ROOM.get(env.MATCH_ROOM.idFromString(matchId))

/** Edits the stored game state, then evicts the room so it reloads the edit. */
async function editState(matchId: string, edit: (s: GameState) => void) {
  await runInDurableObject(stub(matchId), (_, state) => {
    const s = JSON.parse(state.storage.sql.exec("SELECT state FROM snapshot").one().state as string) as GameState
    edit(s)
    state.storage.sql.exec("UPDATE snapshot SET state = ?", JSON.stringify(s))
  })
  await evictDurableObject(stub(matchId))
}

/** A client socket with a queue of received messages. */
async function connect(matchId: string) {
  const res = await exports.default.fetch(`https://game/api/matches/${matchId}/ws`, { headers: { Upgrade: "websocket" } })
  const ws = res.webSocket!
  ws.accept()
  const queue: Msg[] = []
  const waiters: (() => void)[] = []
  let closed = false
  ws.addEventListener("message", (e: MessageEvent) => {
    queue.push(JSON.parse(e.data as string))
    waiters.shift()?.()
  })
  ws.addEventListener("close", () => {
    closed = true
    waiters.splice(0).forEach((w) => w())
  })
  const client = {
    ws,
    get closed() {
      return closed
    },
    send(msg: object) {
      ws.send(JSON.stringify(msg))
    },
    /** The next message of type `t`, skipping others. */
    async next<T extends Msg["t"]>(t: T): Promise<Extract<Msg, { t: T }>> {
      for (;;) {
        const i = queue.findIndex((m) => m.t === t)
        if (i >= 0) return queue.splice(i, 1)[0] as Extract<Msg, { t: T }>
        if (closed) throw new Error(`closed while waiting for ${t}`)
        await new Promise<void>((resolve) => waiters.push(resolve))
      }
    },
    command(id: number, command: Command) {
      ws.send(JSON.stringify({ t: "command", id, command }))
    },
  }
  return client
}

async function seat(matchId: string, token: string, lastSeq = -1) {
  const c = await connect(matchId)
  c.send({ t: "hello", token, lastSeq })
  const welcome = await c.next("welcome")
  return { c, welcome }
}

describe("matches", () => {
  it("creates a match with one secret token per seat, defaulting the deadline by match type", async () => {
    const live = await createMatch({ type: "live" })
    expect(live.matchId).toMatch(/^[0-9a-f]{64}$/)
    expect(live.tokens).toHaveLength(2)
    expect(live.tokens[0]).not.toBe(live.tokens[1])
    const byTurn = await createMatch({ type: "byTurn" })
    const { welcome } = await seat(byTurn.matchId, byTurn.tokens[1])
    expect(welcome.seat).toBe(1)
    expect(welcome.match).toMatchObject({ type: "byTurn", turnSeconds: 86_400, misses: [0, 0] })
    expect(welcome.match.deadline! - welcome.match.now).toBeGreaterThan(86_000_000)

    const bad = await exports.default.fetch("https://game/api/matches", { method: "POST", body: JSON.stringify({ type: "live", turnSeconds: 5 }) })
    expect(bad.status).toBe(400)
    const badMap = await exports.default.fetch("https://game/api/matches", { method: "POST", body: JSON.stringify({ type: "live", map: "Atlantis" }) })
    expect(badMap.status).toBe(400)
    const plain = await exports.default.fetch("https://game/api/matches", { method: "POST", body: JSON.stringify({ type: "live" }) })
    const coral = (await plain.json()) as CreateMatchResponse
    expect((await seat(coral.matchId, coral.tokens[0])).welcome.view.mapName).toBe("Coral Strait")
  })

  it("stores only token hashes and closes sockets with a wrong token", async () => {
    const { matchId, tokens } = await createMatch()
    const stored = await runInDurableObject(stub(matchId), (_, state) => state.storage.sql.exec("SELECT data FROM match").one().data as string)
    expect(stored).not.toContain(tokens[0])
    const c = await connect(matchId)
    c.send({ t: "hello", token: "nope", lastSeq: -1 })
    expect(await c.next("error")).toEqual({ t: "error", reason: "This seat link is not valid" })
  })

  it("applies commands from the active seat only and sends both seats the events and presence", async () => {
    const { matchId, tokens } = await createMatch()
    const red = await seat(matchId, tokens[0])
    expect(red.welcome).toMatchObject({ seat: 0, seq: 0 })
    expect(await red.c.next("presence")).toEqual({ t: "presence", connected: [true, false] })
    const blue = await seat(matchId, tokens[1])
    expect(await red.c.next("presence")).toEqual({ t: "presence", connected: [true, true] })

    blue.c.command(1, { c: "endTurn" })
    expect(await blue.c.next("rejected")).toEqual({ t: "rejected", id: 1, reason: "It is not your turn" })
    red.c.command(2, { c: "build", at: { col: 2, row: 1 }, type: "BTL" })
    expect((await red.c.next("rejected")).reason).toMatch(/not available/)
    red.c.command(3, { c: "order", unit: "x", path: "y", action: {} } as unknown as Command)
    expect(await red.c.next("rejected")).toEqual({ t: "rejected", id: 3, reason: "Malformed command" })

    red.c.command(4, { c: "build", at: { col: 2, row: 1 }, type: "INF" })
    for (const s of [red, blue]) {
      const ev = await s.c.next("events")
      expect(ev.seq).toBe(1)
      expect(ev.events).toEqual([{ e: "built", unit: 2, type: "INF", at: { col: 2, row: 1 }, cost: 1000 }])
      expect(ev.view.units.map((u) => u.type)).toEqual(["INF", "INF"])
    }

    blue.c.ws.close(1000, "bye")
    expect(await red.c.next("presence")).toEqual({ t: "presence", connected: [true, false] })
  })

  it("keeps the match across hibernation and gives a reconnecting seat the current view", async () => {
    const { matchId, tokens } = await createMatch()
    const red = await seat(matchId, tokens[0])
    red.c.command(1, { c: "build", at: { col: 2, row: 1 }, type: "INF" })
    await red.c.next("events")
    red.c.command(2, { c: "endTurn" })
    const ended = await red.c.next("events")

    // Evict the room from memory with its socket hibernated, as Cloudflare does with idle rooms.
    await evictDurableObject(stub(matchId))
    const blue = await seat(matchId, tokens[1], -1)
    expect(blue.welcome.seq).toBe(2)
    expect(blue.welcome.view).toEqual(ended.view)
    expect(blue.welcome.view.activeSeat).toBe(1)

    // The hibernated socket still has its seat.
    red.c.command(3, { c: "endTurn" })
    expect((await red.c.next("rejected")).reason).toBe("It is not your turn")

    // Closing and reopening the seat link.
    blue.c.ws.close(1000, "tab closed")
    const again = await seat(matchId, tokens[1], 2)
    expect(again.welcome).toMatchObject({ seat: 1, seq: 2 })
  })

  it("rolls luck on the server and records the rolls in the log", async () => {
    const { matchId, tokens } = await createMatch()
    // Put a seat 0 Heavy Tank next to seat 1's Infantry.
    await editState(matchId, (s) => void s.units.push({ id: 9, type: "HTK", owner: 0, col: 14, row: 10, hp: 100, fuel: 70, ammo: 9, ready: true }))
    const red = await seat(matchId, tokens[0])
    red.c.command(1, { c: "order", unit: 9, path: [{ col: 14, row: 10 }], action: { a: "attack", target: { col: 14, row: 11 } } })
    const ev = await red.c.next("events")
    const hit = ev.events.find((e) => e.e === "attacked")!
    const log = await runInDurableObject(stub(matchId), (_, state) => state.storage.sql.exec("SELECT * FROM log").toArray())
    expect(log).toHaveLength(1)
    const rolls = JSON.parse(log[0].rolls as string) as number[]
    expect(rolls).toHaveLength(2)
    for (const r of rolls) expect(r).toBeGreaterThanOrEqual(0), expect(r).toBeLessThanOrEqual(9)
    // HTK's machine gun (105) against full-HP INF on road (no stars): floor((105 + luck) × 10 × 100 / 1000); the event reports the uncapped damage.
    expect(hit.e === "attacked" && hit.damage).toBe(105 + rolls[0])
    expect(JSON.parse(log[0].command as string).action.a).toBe("attack")
  })
})

describe("turn deadline", () => {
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

  it("ends the turn at the deadline and forfeits a seat on its second miss in a row", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", turnSeconds: 180 })
    const red = await seat(matchId, tokens[0])
    await expire(matchId)
    let ev = await red.c.next("events")
    expect(ev.events[0]).toMatchObject({ e: "turnStarted", seat: 1 })
    expect(ev.match.misses).toEqual([1, 0])
    expect(ev.match.deadline! - ev.match.now).toBeGreaterThan(170_000)

    await expire(matchId) // Blue misses once.
    ev = await red.c.next("events")
    expect(ev.match.misses).toEqual([1, 1])
    await expire(matchId) // Red's second miss in a row.
    ev = await red.c.next("events")
    expect(ev.events).toEqual([
      { e: "eliminated", seat: 0, reason: "resign" },
      { e: "matchOver", winner: 1 },
    ])
    expect(ev.match.deadline).toBeNull()
    const log = await runInDurableObject(stub(matchId), (_, state) => state.storage.sql.exec("SELECT command, auto FROM log").toArray())
    expect(log.map((r) => [JSON.parse(r.command as string).c, r.auto])).toEqual([
      ["endTurn", 1],
      ["endTurn", 1],
      ["resign", 1],
    ])
    red.c.command(1, { c: "endTurn" })
    expect((await red.c.next("rejected")).reason).toBe("The match is over")
  })

  it("resets a seat's misses when it ends its turn itself", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", turnSeconds: 180 })
    const red = await seat(matchId, tokens[0])
    await expire(matchId)
    await red.c.next("events")
    await expire(matchId)
    await red.c.next("events")
    red.c.command(1, { c: "endTurn" })
    const ev = await red.c.next("events")
    expect(ev.match.misses).toEqual([0, 1])
  })

  it("sets no alarm for a match without a deadline", async () => {
    const { matchId } = await createMatch({ type: "byTurn", turnSeconds: null })
    expect(await runDurableObjectAlarm(stub(matchId))).toBe(false)
  })
})

describe("milestone 3 rules online", () => {
  it("hides a submerged Submarine from the other seat's view and events, but not from its owner", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", map: "Coral Strait" })
    await editState(matchId, (s) => void s.units.push({ id: 9, type: "SUB", owner: 0, col: 6, row: 6, hp: 100, fuel: 60, ammo: 6, ready: true }))
    const red = await seat(matchId, tokens[0])
    const blue = await seat(matchId, tokens[1])
    expect(blue.welcome.view.units.map((u) => u.id)).toContain(9)

    red.c.command(1, { c: "order", unit: 9, path: [{ col: 6, row: 6 }], action: { a: "dive" } })
    const redDive = await red.c.next("events")
    const blueDive = await blue.c.next("events")
    expect(redDive.events).toEqual([{ e: "submerged", unit: 9, submerged: true }])
    expect(redDive.view.units.find((u) => u.id === 9)?.submerged).toBe(true)
    expect(blueDive.seq).toBe(1)
    expect(blueDive.events).toEqual([])
    expect(blueDive.view.units.map((u) => u.id)).not.toContain(9)

    red.c.command(2, { c: "endTurn" })
    await red.c.next("events")
    const blueTurn = await blue.c.next("events")
    expect(blueTurn.events.some((e) => JSON.stringify(e).includes('"unit":9'))).toBe(false)
    expect(blueTurn.view.units.map((u) => u.id)).not.toContain(9)
    // A reconnecting Blue does not see it either.
    blue.c.ws.close(1000, "tab closed")
    const again = await seat(matchId, tokens[1])
    expect(again.welcome.view.units.map((u) => u.id)).not.toContain(9)
    expect((await seat(matchId, tokens[0])).welcome.view.units.map((u) => u.id)).toContain(9)
  })

  it("broadcasts crashes and the rout they cause at the start of the next turn, and stops the clock", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", turnSeconds: 180 })
    // Blue's only unit is a Fighter with 1 fuel; its daily upkeep crashes it when Blue's turn starts.
    await editState(matchId, (s) => {
      s.units = [{ id: 9, type: "FTR", owner: 1, col: 14, row: 10, hp: 100, fuel: 1, ammo: 9, ready: true }]
    })
    const red = await seat(matchId, tokens[0])
    const blue = await seat(matchId, tokens[1])
    red.c.command(1, { c: "endTurn" })
    for (const s of [red, blue]) {
      const ev = await s.c.next("events")
      expect(ev.events.filter((e) => e.e !== "turnStarted" && e.e !== "resupplied")).toEqual([
        { e: "destroyed", unit: 9, reason: "fuel" },
        { e: "eliminated", seat: 1, reason: "rout" },
        { e: "matchOver", winner: 0 },
      ])
      expect(ev.match.deadline).toBeNull()
    }
    expect(await runDurableObjectAlarm(stub(matchId))).toBe(false)
  })
})

