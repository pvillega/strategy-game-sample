// Milestone 4's done criterion: two scripted clients play a fog-of-war match against the room in
// Miniflare, each logging every message it receives. Afterwards the match is replayed from the room's
// command log, and every logged message is checked against the full state after the command it answers
// with a vision rule written here from docs/specs/02-game-rules.md, independently of the engine's own.
// Fog messages carry no seq, so the test ties each message to its command by a round trip on each socket.
import { exports } from "cloudflare:workers"
import { evictDurableObject, runInDurableObject } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import type { Action, Command, GameEvent, Tile } from "@game/protocol"
import {
  apply,
  attackTargets,
  canEndOn,
  createGame,
  damagePreview,
  distance,
  findUnit,
  pathTo,
  propertyAt,
  reachable,
  rules,
  unitAt,
  validate,
  type GameState,
  type MapFile,
  type Unit,
} from "@game/engine"
import coralStrait from "../../../maps/coral-strait.json"
import { createMatch, editState, seat, stub, type Msg } from "./helpers"

const MAX_TURNS = 30

// ---- The rules of "Fog of war" in 02-game-rules.md, restated for the check ----

const tileId = (s: GameState, t: Tile) => s.tiles[t.row * s.width + t.col]
const isAir = (u: Unit) => ["heli", "plane"].includes(rules.units[u.type].class)
const sightRange = (s: GameState, u: Unit) =>
  rules.units[u.type].vision + (rules.units[u.type].class === "foot" && tileId(s, u) === "mountain" ? 3 : 0)

/** Whether a tile is within the seat's vision: a unit's vision range, or its own property. */
function inSight(s: GameState, seat: number, t: Tile): boolean {
  return (
    s.units.some((u) => u.owner === seat && distance(u, t) <= sightRange(s, u)) ||
    s.properties.some((p) => p.owner === seat && p.col === t.col && p.row === t.row)
  )
}

/** Whether the seat may see an enemy `unit` standing on `at` in the full state `s`. */
function maySee(s: GameState, seat: number, unit: Unit, at: Tile = unit): boolean {
  const adjacent = s.units.some((u) => u.owner === seat && distance(u, at) === 1)
  if (unit.submerged) return adjacent
  if (["woods", "reef"].includes(tileId(s, at)) && !isAir(unit)) return adjacent
  return inSight(s, seat, at)
}

/**
 * Every way a message to `seat` leaks something. `before` and `after` are the full states around the
 * command it answers; `known` is the owner the seat last saw of each property, tracked over every command.
 */
function leaks(msg: Msg, seat: number, before: GameState | null, after: GameState, known: (number | null)[], previous: GameState | null): string[] {
  if (msg.t !== "welcome" && msg.t !== "events") return []
  const out: string[] = []
  const v = msg.view
  if (msg.seq !== null) out.push("message carries a seq")
  if (JSON.stringify(v).includes('"known"')) out.push("view carries known owners")
  if (JSON.stringify(v).includes('"serial"')) out.push("view carries creation order")
  if (v.nextUnitId !== null) out.push("view carries the unit counter")
  if (v.units.some((u, i) => i > 0 && u.id < v.units[i - 1].id)) out.push("view lists units in an order other than by id")
  v.players.forEach((p, i) => i !== seat && (p.funds !== null || p.hadUnit !== null) && out.push(`view shows seat ${i}'s funds or first build`))
  for (const u of v.units) {
    if (u.owner === seat) continue
    const real = after.units.find((r) => r.id === u.id)
    if (!real) out.push(`view has enemy unit ${u.id}, which is not on the map`)
    else if (!maySee(after, seat, real)) out.push(`view shows hidden enemy ${u.type} ${u.id} at (${real.col},${real.row})`)
    if (u.cargo?.length) out.push(`view shows the cargo of enemy unit ${u.id}`)
  }
  v.properties.forEach((p, i) => {
    const real = after.properties[i]
    const where = `(${p.col},${p.row})`
    if (real.owner === seat || inSight(after, seat, p)) {
      if (p.owner !== real.owner || p.capture !== real.capture) out.push(`property at ${where} in sight not shown as it is`)
    } else if (p.owner !== known[i] || p.capture !== 20) out.push(`property at ${where} out of sight shows more than its last known owner`)
  })
  if (msg.t !== "events") return out
  if (msg.events.length === 0 && previous && JSON.stringify(v) === JSON.stringify(previous) && before!.activeSeat !== seat) {
    out.push("sent a message that tells nothing, which counts the other seat's orders")
  }
  const b = before!
  const enemy = (id: number) => {
    const u = findUnit(after, id) ?? findUnit(b, id)
    return u && u.owner !== seat ? u : undefined
  }
  const seen = (id: number) => {
    if (!enemy(id)) return true
    const now = after.units.find((u) => u.id === id)
    if (now) return maySee(after, seat, now)
    const then = b.units.find((u) => u.id === id)
    return then ? maySee(b, seat, then) : false // enemy cargo is never seen
  }
  for (const e of msg.events as GameEvent[]) {
    const named = (["unit", "attacker", "defender", "into", "from", "by"] as const).flatMap((k) =>
      k in e && typeof (e as Record<string, unknown>)[k] === "number" ? [(e as unknown as Record<string, number>)[k]] : [],
    )
    if ("units" in e) {
      named.push(...e.units)
      if (e.units.some((id, i) => i > 0 && id < e.units[i - 1])) out.push(`event ${e.e} lists units in an order other than by id`)
    }
    // A move may name a unit that ends out of sight: it shows the unit only on the tiles it was seen on, checked below.
    if (e.e !== "moved") for (const id of named) if (!seen(id)) out.push(`event ${e.e} names hidden enemy unit ${id}`)
    if (e.e === "moved" && enemy(e.unit)) {
      const unit = b.units.find((u) => u.id === e.unit)!
      for (const t of e.path) if (!maySee(b, seat, unit, t)) out.push(`move of ${e.unit} shows hidden tile (${t.col},${t.row})`)
    }
    if (e.e === "turnStarted" && e.seat !== seat && e.income !== null) out.push(`income of seat ${e.seat} shown`)
    if (e.e === "buildBlocked" && b.activeSeat !== seat && unitAt(after, e.at)?.owner !== seat) out.push("blocked build shown to a third seat")
    if ((e.e === "captured" || e.e === "captureProgress") && !inSight(b, seat, e.at) && !inSight(after, seat, e.at)) {
      out.push(`capture shown at (${e.at.col},${e.at.row}) out of sight`)
    }
  }
  // Start-of-turn repairs and crashes of enemy units come in runs ordered by id, not creation order.
  const events = msg.events as GameEvent[]
  for (let i = 1; i < events.length; i++) {
    const [p, e] = [events[i - 1], events[i]]
    const kind = (x: GameEvent) => (x.e === "repaired" || (x.e === "destroyed" && x.reason === "fuel")) && enemy(x.unit) ? x.e : null
    if (kind(e) && kind(p) === kind(e) && (e as { unit: number }).unit < (p as { unit: number }).unit) out.push(`${e.e} events in creation order`)
  }
  return out
}

// ---- A greedy scripted player that decides from its own view only ----

const BUILDS: Record<string, string[]> = { factory: ["LTK", "SCT", "INF"], airport: ["GUN"], port: ["SUB"] }

/** `sentries` hold their tile, so the other side's units run into them while they hide in Woods. */
function nextCommand(v: GameState, seat: number, sentries: number[]): Command {
  const enemyHq = v.properties.find((p) => p.type === "hq" && p.owner !== null && p.owner !== seat)
  // By position, not id: ids are random under fog, and the match must play the same every run.
  const byTile = (a: Tile, b: Tile) => a.row - b.row || a.col - b.col
  for (const u of [...v.units].sort(byTile)) {
    if (u.owner !== seat || !u.ready) continue
    if (sentries.includes(u.id)) return { c: "order", unit: u.id, path: [{ col: u.col, row: u.row }], action: { a: "wait" } }
    const ok = (c: Command) => validate(v, seat, c) === null
    const here = { col: u.col, row: u.row }
    const reach = reachable(v, u)
    const ends = [...reach.keys()]
      .map((k) => ({ col: k % v.width, row: Math.floor(k / v.width) }))
      .filter((t) => canEndOn(v, u, t) && (!unitAt(v, t) || unitAt(v, t) === u))
    const order = (to: Tile, action: Action): Command => ({
      c: "order",
      unit: u.id,
      path: pathTo(v, reach, to)!,
      action,
    })
    let best: { c: Command; score: number } | null = null
    for (const to of ends) {
      for (const target of attackTargets(v, u, to, to.col !== u.col || to.row !== u.row).sort(byTile)) {
        const preview = damagePreview(v, u, to, target)
        const c = order(to, { a: "attack", target: { col: target.col, row: target.row } })
        if (preview && (!best || preview.max > best.score) && ok(c)) best = { c, score: preview.max }
      }
    }
    if (best) return best.c
    if (rules.units[u.type].canCapture) {
      const prey = ends
        .filter((t) => propertyAt(v, t) && propertyAt(v, t)!.owner !== seat)
        .sort((a, b) => distance(a, enemyHq ?? a) - distance(b, enemyHq ?? b))[0]
      if (prey && ok(order(prey, { a: "capture" }))) return order(prey, { a: "capture" })
    }
    if (u.submerged === false && ok(order(here, { a: "dive" }))) return order(here, { a: "dive" })
    const goal = enemyHq ?? { col: v.width >> 1, row: v.height >> 1 }
    const to = ends.sort((a, b) => distance(a, goal) - distance(b, goal))[0] ?? here
    const move = order(to, { a: "wait" })
    return ok(move) ? move : order(here, { a: "wait" })
  }
  for (const p of v.properties) {
    if (p.owner !== seat || !BUILDS[p.type]) continue
    for (const type of BUILDS[p.type]) {
      const c: Command = { c: "build", at: { col: p.col, row: p.row }, type }
      if (validate(v, seat, c) === null) return c
    }
  }
  return { c: "endTurn" }
}

describe("fog of war online", () => {
  it("never sends a seat an enemy unit, funds, or counts outside its vision across a scripted match", async () => {
    const { matchId, tokens } = await createMatch({ type: "byTurn", map: "Coral Strait", fog: true })
    // Blue sentries hold Woods and the road on Red's way to Blue's HQ, where Red's longer moves run past its vision,
    // and the Woods at (7,0) beside Red's Airport, which units leaving it run into.
    const SENTRY_TILES: Tile[] = [
      { col: 18, row: 5 }, { col: 14, row: 2 }, { col: 15, row: 1 }, { col: 12, row: 3 }, { col: 9, row: 1 }, { col: 19, row: 3 },
      { col: 18, row: 7 }, { col: 18, row: 8 }, { col: 17, row: 9 }, { col: 17, row: 10 }, { col: 16, row: 11 }, { col: 7, row: 0 },
    ]
    const sentries = SENTRY_TILES.map((_, i) => 9001 + i)
    await editState(matchId, (s) => {
      SENTRY_TILES.forEach((t, i) => s.units.push({ id: sentries[i], type: "INF", owner: 1, ...t, hp: 100, fuel: 60, ammo: null, ready: true }))
      s.players[1].hadUnit = true
      // Luck off makes the match the same every run, so it reliably reaches its ambushes.
      s.settings.luck = false
    })
    const clients = [await seat(matchId, tokens[0]), await seat(matchId, tokens[1])].map((x) => x.c)
    /** Each seat's view messages, with the number of commands applied when each was sent. */
    const received: { msg: Msg; step: number }[][] = [[], []]
    const views = clients.map((c) => (c.log.find((m) => m.t === "welcome") as Extract<Msg, { t: "welcome" }>).view)
    clients.forEach((c, i) => received[i].push({ msg: c.log.find((m) => m.t === "welcome")!, step: 0 }))
    let step = 0
    let id = 1
    /** Waits for everything the room sent a seat so far: a refused no-op command answers after it. */
    const drain = async (seatNo: number) => {
      clients[seatNo].command(id++, { c: "build", at: { col: -1, row: -1 }, type: "INF" })
      for (;;) {
        const m = await clients[seatNo].next("events", "rejected")
        if (m.t === "rejected") return
        received[seatNo].push({ msg: m, step })
        views[seatNo] = m.view
      }
    }
    // Refusals for a target hidden from the seat must read the same as for an empty tile.
    const probes = { done: 0, problems: [] as string[] }
    const probe = async (active: number) => {
      const full = await runInDurableObject(stub(matchId), (_, st) => JSON.parse(st.storage.sql.exec("SELECT state FROM snapshot").one().state as string) as GameState)
      const hidden = full.units.find((u) => u.owner !== active && !maySee(full, active, u))
      const mine = full.units.find((u) => u.owner === active && u.ready)
      const empty = { col: 0, row: 6 }
      if (!hidden || !mine || unitAt(full, empty)) return
      const reasons: string[] = []
      for (const target of [{ col: hidden.col, row: hidden.row }, empty]) {
        clients[active].command(id++, { c: "order", unit: mine.id, path: [{ col: mine.col, row: mine.row }], action: { a: "attack", target } })
        reasons.push((await clients[active].next("rejected")).reason)
      }
      probes.done++
      if (reasons[0] !== reasons[1]) probes.problems.push(`refusal reveals hidden unit ${hidden.id}: "${reasons[0]}" vs "${reasons[1]}"`)
    }

    let turns = 0
    let turnStart = true
    while (turns < MAX_TURNS && views[0].winner === null) {
      const active = views[0].activeSeat
      if (turnStart) await probe(active)
      turnStart = false
      const command = nextCommand(views[active], active, sentries)
      clients[active].command(id++, command)
      const reply = await clients[active].next("events", "rejected")
      if (reply.t === "rejected") throw new Error(`rejected ${JSON.stringify(command)}: ${reply.reason}`)
      step++
      received[active].push({ msg: reply, step })
      views[active] = reply.view
      await drain(1 - active)
      if (command.c === "endTurn") {
        turns++
        turnStart = true
      }
      if (turns === MAX_TURNS / 2 && command.c === "endTurn") {
        // Halfway, Blue closes the tab, the room hibernates, and Blue reopens the seat link.
        clients[1].ws.close(1000, "tab closed")
        await evictDurableObject(stub(matchId))
        const again = await seat(matchId, tokens[1])
        clients[1] = again.c
        received[1].push({ msg: again.welcome, step })
        views[1] = again.welcome.view
      }
    }

    // Replay the room's log from the edited start to get the full state after every command.
    const log = await runInDurableObject(stub(matchId), (_, state) =>
      state.storage.sql.exec("SELECT seq, command, rolls FROM log ORDER BY seq").toArray(),
    )
    expect(log).toHaveLength(step)
    const snapshot = await runInDurableObject(stub(matchId), (_, state) => state.storage.sql.exec("SELECT state FROM snapshot").one().state as string)
    const start = createGame(coralStrait as MapFile, { fog: true })
    SENTRY_TILES.forEach((t, i) => start.units.push({ id: sentries[i], type: "INF", owner: 1, ...t, hp: 100, fuel: 60, ammo: null, ready: true }))
    start.players[1].hadUnit = true
    start.settings.luck = false
    const states: GameState[] = [start]
    const fullEvents: GameEvent[][] = [[]]
    for (const row of log) {
      const r = apply(states.at(-1)!, JSON.parse(row.command as string), JSON.parse(row.rolls as string))
      states.push(r.state)
      fullEvents.push(r.events)
    }
    expect(JSON.parse(snapshot)).toEqual(states.at(-1))
    // Unit ids are random: the units built do not have ids near the build counts 1, 2, 3, ….
    const built = states.at(-1)!.units.filter((u) => u.serial !== undefined && u.serial > 1 && !sentries.includes(u.id))
    expect(built.length).toBeGreaterThan(5)
    expect(built.filter((u) => u.id < 10_000).length).toBe(0)

    // The owner each seat last saw of each property, after every command, by the rule in 02-game-rules.md.
    const knownAt = [0, 1].map((seatNo) => {
      let known = states[0].properties.map((p) => p.owner)
      const all = [known]
      for (let k = 1; k < states.length; k++) {
        known = states[k].properties.map((p, i) => (inSight(states[k], seatNo, p) || states[k - 1].properties[i].owner === seatNo ? p.owner : known[i]))
        all.push(known)
      }
      return all
    })

    const problems: string[] = [...probes.problems]
    const counts = { messages: 0, enemySightings: 0, hiddenEnemies: 0, ambushes: 0, nullAttackers: 0, trimmedMoves: 0, unsent: 0 }
    received.forEach((msgs, s) => {
      let previous: GameState | null = null
      counts.unsent += step - msgs.filter((m) => m.msg.t === "events").length
      for (const { msg, step: k } of msgs) {
        counts.messages++
        if (msg.t !== "welcome" && msg.t !== "events") continue
        const after = states[k]
        const before = k > 0 ? states[k - 1] : null
        problems.push(...leaks(msg, s, msg.t === "events" ? before : null, after, knownAt[s][k], previous).map((p) => `seat ${s}, step ${k}: ${p}`))
        previous = msg.view
        const enemies = after.units.filter((u) => u.owner !== s)
        const shown = msg.view.units.filter((u) => u.owner !== s)
        counts.enemySightings += shown.length
        counts.hiddenEnemies += enemies.length - shown.length
        // Completeness: every enemy the seat may see is in its view, as it is in the full state.
        for (const u of enemies) {
          if (!maySee(after, s, u)) continue
          const v = shown.find((x) => x.id === u.id)
          const { cargo: _c, serial: _s, ...real } = u
          if (!v) problems.push(`seat ${s}, step ${k}: visible enemy ${u.id} missing from view`)
          else if (JSON.stringify({ ...v, cargo: undefined }) !== JSON.stringify(real)) problems.push(`seat ${s}, step ${k}: enemy ${u.id} differs from the full state`)
        }
        if (msg.t === "events") {
          for (const e of msg.events) {
            if (e.e === "ambushed") counts.ambushes++
            if (e.e === "attacked" && e.attacker === null) counts.nullAttackers++
          }
          for (const full of fullEvents[k]) {
            if (full.e !== "moved") continue
            const sent = msg.events.find((e) => e.e === "moved" && e.unit === full.unit)
            if (sent && sent.e === "moved" && sent.path.length < full.path.length) counts.trimmedMoves++
          }
        }
      }
    })
    console.log(`fog match: ${log.length} commands, ${turns} turns, ${probes.done} refusal probes`, counts)
    expect(problems).toEqual([])
    // The match exercised fog: enemies seen and hidden, moves trimmed, ambushes, unseen attackers, unsent messages.
    expect(turns).toBeGreaterThanOrEqual(10)
    expect(counts.enemySightings).toBeGreaterThan(0)
    expect(counts.hiddenEnemies).toBeGreaterThan(0)
    expect(counts.trimmedMoves).toBeGreaterThan(0)
    expect(counts.ambushes).toBeGreaterThan(0)
    expect(counts.nullAttackers).toBeGreaterThan(0)
    expect(counts.unsent).toBeGreaterThan(0)
    expect(probes.done).toBeGreaterThan(5)

    // Commands per turn stay hidden while the match runs.
    const stats = await exports.default.fetch(`https://game/api/matches/${matchId}/stats`)
    expect(stats.status).toBe(400)
  })

  it("ambushes a move into a unit hidden in Woods and tells only what each seat saw", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", map: "Twin Rivers", fog: true })
    // Red's Light Tank on its Factory at (5,2); Blue's Infantry two tiles east in Woods, hidden from it.
    await editState(matchId, (s) => {
      s.tiles[2 * s.width + 7] = "woods"
      s.units.push({ id: 20, type: "LTK", owner: 0, col: 5, row: 2, hp: 100, fuel: 60, ammo: 8, ready: true })
      s.units.push({ id: 21, type: "INF", owner: 1, col: 7, row: 2, hp: 100, fuel: 60, ammo: null, ready: true })
    })
    const red = await seat(matchId, tokens[0])
    const blue = await seat(matchId, tokens[1])
    expect(red.welcome.view.units.map((u) => u.id)).not.toContain(21)
    expect(blue.welcome.view.players[0].funds).toBeNull()
    red.c.command(1, { c: "order", unit: 20, path: [{ col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 }, { col: 8, row: 2 }], action: { a: "wait" } })
    const r = await red.c.next("events", "rejected")
    expect(r.t).toBe("events")
    if (r.t !== "events") return
    expect(r.events).toEqual([
      { e: "moved", unit: 20, path: [{ col: 5, row: 2 }, { col: 6, row: 2 }] },
      { e: "ambushed", unit: 20, by: 21 },
    ])
    expect(r.view.units.find((u) => u.id === 21)).toMatchObject({ col: 7, row: 2 })
    const b = await blue.c.next("events")
    expect(b.events.map((e) => e.e)).toEqual(["moved", "ambushed"])
  })

  it("refuses paths and builds for what the seat sees, never for a unit hidden from it", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", map: "Coral Strait", fog: true })
    // Red's Light Tank at (11,1); Blue's Infantry two tiles west in Woods at (9,1), and a submerged Blue
    // Submarine on Red's Port at (9,5). Red has no other units, so it sees neither.
    await editState(matchId, (s) => {
      s.tiles.splice(1 * s.width + 9, 3, "woods", "plains", "plains")
      s.units.push({ id: 20, type: "LTK", owner: 0, col: 11, row: 1, hp: 100, fuel: 60, ammo: 8, ready: true })
      s.units.push({ id: 21, type: "INF", owner: 1, col: 9, row: 1, hp: 100, fuel: 60, ammo: null, ready: true })
      s.units.push({ id: 22, type: "SUB", owner: 1, col: 9, row: 5, hp: 100, fuel: 60, ammo: 6, ready: true, submerged: true })
      s.players[0].funds = 0
    })
    const red = await seat(matchId, tokens[0])
    const blue = await seat(matchId, tokens[1])
    expect(red.welcome.view.units.map((u) => u.id)).toEqual([20])

    // Each command is refused for a reason found later than the hidden unit, so judging it on the full
    // state would give a different one: the path would be blocked, the Port occupied.
    const through = [{ col: 11, row: 1 }, { col: 10, row: 1 }, { col: 9, row: 1 }, { col: 11, row: 1 }]
    red.c.command(1, { c: "order", unit: 20, path: through, action: { a: "wait" } })
    expect((await red.c.next("rejected")).reason).toBe("The path is not a chain of adjacent tiles")
    red.c.command(2, { c: "order", unit: 20, path: through.slice(0, 3), action: { a: "attack", target: { col: 9, row: 0 } } })
    expect((await red.c.next("rejected")).reason).toBe("There is no enemy unit there")
    red.c.command(3, { c: "build", at: { col: 9, row: 5 }, type: "CRU" })
    expect((await red.c.next("rejected")).reason).toBe("Not enough funds")

    // With the funds, the build goes through and is blocked: nothing built, nothing spent, and only
    // Red and the Submarine's owner hear of it.
    await editState(matchId, (s) => void (s.players[0].funds = 30_000))
    red.c.command(4, { c: "build", at: { col: 9, row: 5 }, type: "CRU" })
    const r = await red.c.next("events", "rejected")
    expect(r.t === "events" && r.events).toEqual([{ e: "buildBlocked", at: { col: 9, row: 5 } }])
    expect(r.t === "events" && r.view.players[0].funds).toBe(30_000)
    expect((await blue.c.next("events")).events).toEqual([{ e: "buildBlocked", at: { col: 9, row: 5 } }])
  })

  it("tells another seat its enemy's start-of-turn repairs by id, and the owner in creation order", async () => {
    const { matchId, tokens } = await createMatch({ type: "live", map: "Coral Strait", fog: true })
    // Two damaged Blue Infantry on Blue's HQ (17,13) and Factory (14,12), built in the opposite order of
    // their ids, and a Red Infantry between them that sees both.
    await editState(matchId, (s) => {
      s.units = [
        { id: 70, serial: 1, type: "INF", owner: 1, col: 17, row: 13, hp: 50, fuel: 60, ammo: null, ready: true },
        { id: 60, serial: 2, type: "INF", owner: 1, col: 14, row: 12, hp: 50, fuel: 60, ammo: null, ready: true },
        { id: 50, serial: 3, type: "INF", owner: 0, col: 16, row: 12, hp: 100, fuel: 60, ammo: null, ready: true },
      ]
      s.players[1].funds = 10_000
    })
    const red = await seat(matchId, tokens[0])
    const blue = await seat(matchId, tokens[1])
    expect(red.welcome.view.units.map((u) => u.id)).toEqual([50, 60, 70])
    red.c.command(1, { c: "endTurn" })
    const repairs = async (c: typeof red.c) => (await c.next("events")).events.flatMap((e) => (e.e === "repaired" ? [e.unit] : []))
    expect(await repairs(red.c)).toEqual([60, 70])
    expect(await repairs(blue.c)).toEqual([70, 60])
  })
})
