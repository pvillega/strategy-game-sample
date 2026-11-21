// One match: the authoritative state, command handling, the turn deadline, and its players' sockets.
// See "Handling a command" in docs/specs/04-multiplayer-architecture.md. This file holds no
// Cloudflare types: storage, sockets, and the alarm come in through `RoomHost`, so the same logic
// can later run in a Node process on a VPS.
import type {
  ClientMessage,
  Command,
  CreateMatchRequest,
  LogEntry,
  MatchInfo,
  MatchType,
  ReplayResponse,
  ServerMessage,
  Tile,
} from "@game/protocol"
import {
  MAX_UNIT_ID,
  apply,
  createGame,
  eventsFor,
  idRollsNeeded,
  luckRollsNeeded,
  playerView,
  validate,
  validateUnitSet,
  type GameState,
  type MapFile,
} from "@game/engine"
import coralStrait from "../../../maps/coral-strait.json"
import twinRivers from "../../../maps/twin-rivers.json"
import triValley from "../../../maps/tri-valley.json"
import fourCorners from "../../../maps/four-corners.json"

/** The built-in maps a match can be created on; the first is the default. */
export const MAPS = [coralStrait, twinRivers, triValley, fourCorners] as MapFile[]

/** The turn deadlines of docs/specs/02-game-rules.md, in seconds; null is no deadline. */
export const TURN_SECONDS: (number | null)[] = [180, 600, 86_400, 259_200, null]
export const DEFAULT_TURN_SECONDS: Record<MatchType, number> = { live: 600, byTurn: 86_400 }
/** Deadlines missed in a row that forfeit the match. */
export const MISSES_TO_FORFEIT = 2
const MAX_MESSAGE_LENGTH = 16_384
const MAX_PATH_LENGTH = 64

export interface MatchRecord {
  type: MatchType
  turnSeconds: number | null
  status: "running" | "over"
  /** SHA-256 of each seat token, hex, in seat order. */
  tokenHashes: string[]
  deadline: number | null
  misses: number[]
  created: number
}

export type { LogEntry }

export interface StoredMatch {
  match: MatchRecord
  state: GameState
  seq: number
}

export interface RoomStorage {
  /** Null when no match was created in this room. */
  load(): StoredMatch | null
  create(match: MatchRecord, state: GameState): void
  /** In one transaction: the match record when it changed (else null), the new snapshot with its seq, and the log entry. */
  commit(match: MatchRecord | null, state: GameState, entry: LogEntry): void
  log(): LogEntry[]
  /** The state the match was created with; null for matches created before milestone 6, which did not store it. */
  start(): GameState | null
}

export interface Connection {
  /** Identifies the underlying socket; two Connections for one socket have the same id. */
  readonly id: unknown
  /** The seat this socket proved with its token, or null before a valid hello. */
  seat(): number | null
  bind(seat: number): void
  send(data: string): void
  close(code: number, reason: string): void
}

export interface RoomHost {
  storage: RoomStorage
  connections(): Connection[]
  setAlarm(at: number | null): void
  now(): number
}

export class RoomError extends Error {}

export class Room {
  /** undefined until first loaded from storage. */
  private current: StoredMatch | null | undefined

  constructor(private host: RoomHost) {}

  private load(): StoredMatch | null {
    if (this.current === undefined) this.current = this.host.storage.load()
    return this.current
  }

  exists(): boolean {
    return this.load() !== null
  }

  /** Creates the match and returns one secret token per seat. */
  async create(request: CreateMatchRequest): Promise<string[]> {
    if (this.load()) throw new RoomError("The match already exists")
    const type = request.type
    if (type !== "live" && type !== "byTurn") throw new RoomError("type must be live or byTurn")
    const turnSeconds = request.turnSeconds === undefined ? DEFAULT_TURN_SECONDS[type] : request.turnSeconds
    if (!TURN_SECONDS.includes(turnSeconds)) throw new RoomError(`turnSeconds must be one of ${TURN_SECONDS.join(", ")}`)
    const map = request.map === undefined ? MAPS[0] : MAPS.find((m) => m.name === request.map)
    if (!map) throw new RoomError(`map must be one of ${MAPS.map((m) => m.name).join(", ")}`)
    if (request.fog !== undefined && typeof request.fog !== "boolean") throw new RoomError("fog must be true or false")
    // The unit set settings go into the state only when given, so a Classic match is stored as before milestone 5.
    const unitSet = request.unitSet === undefined ? {} : { unitSet: request.unitSet, doctrines: request.doctrines }
    if (request.unitSet === undefined && request.doctrines !== undefined) throw new RoomError("doctrines need the Doctrines unit set")
    const unitSetError = validateUnitSet(unitSet, map.seats)
    if (unitSetError) throw new RoomError(unitSetError)
    const state = createGame(map, { fog: request.fog ?? false, ...unitSet })
    const tokens = state.players.map(() => randomToken())
    const now = this.host.now()
    const match: MatchRecord = {
      type,
      turnSeconds,
      status: "running",
      tokenHashes: await Promise.all(tokens.map(sha256)),
      deadline: turnSeconds === null ? null : now + turnSeconds * 1000,
      misses: state.players.map(() => 0),
      created: now,
    }
    this.host.storage.create(match, state)
    this.current = { match, state, seq: 0 }
    this.host.setAlarm(match.deadline)
    return tokens
  }

  async message(conn: Connection, raw: string): Promise<void> {
    let msg: ClientMessage
    try {
      if (raw.length > MAX_MESSAGE_LENGTH) throw new Error()
      msg = JSON.parse(raw)
    } catch {
      return this.fail(conn, "Malformed message")
    }
    if (msg?.t === "hello") return this.hello(conn, msg.token, msg.lastSeq)
    if (msg?.t === "command") return this.command(conn, msg.id, msg.command)
    this.fail(conn, "Unknown message")
  }

  /** Call when a socket has closed or failed. */
  closed(conn: Connection) {
    this.sendPresence(conn)
  }

  /** The turn deadline: end the turn for the active seat, or forfeit it on the second miss in a row. */
  alarm() {
    const m = this.load()
    if (!m || m.match.status !== "running" || m.match.deadline === null) return
    if (this.host.now() < m.match.deadline) {
      this.host.setAlarm(m.match.deadline)
      return
    }
    const seat = m.state.activeSeat
    const misses = [...m.match.misses]
    misses[seat]++
    const command: Command = misses[seat] >= MISSES_TO_FORFEIT ? { c: "resign" } : { c: "endTurn" }
    this.applyCommand(seat, command, true, misses)
  }

  /** Commands per completed turn, from the log; under fog only once the match is over, since it counts each seat's orders. */
  stats(): { seq: number; commandsPerTurn: number[] } {
    const m = this.load()
    if (!m) throw new RoomError("No such match")
    if (m.state.settings.fog && m.match.status === "running") throw new RoomError("Stats of a fog of war match are hidden until it is over")
    const turns: number[] = []
    let count = 0
    for (const entry of this.host.storage.log()) {
      count++
      if (entry.command.c === "endTurn") {
        turns.push(count)
        count = 0
      }
    }
    return { seq: m.seq, commandsPerTurn: turns }
  }

  /**
   * The start state and the full command log, once the match is over. Never while it runs: the log holds
   * every seat's orders and positions, which fog of war (and, without fog, a submerged Submarine) hides.
   */
  replay(): ReplayResponse<GameState> {
    const m = this.load()
    if (!m) throw new RoomError("No such match")
    if (m.match.status === "running") throw new RoomError("The replay is available once the match is over")
    return { start: this.host.storage.start() ?? this.rebuiltStart(m.state), log: this.host.storage.log(), type: m.match.type }
  }

  /** Matches created before the start state was stored began from their map and settings, which createGame repeats exactly. */
  private rebuiltStart(state: GameState): GameState {
    const map = MAPS.find((m) => m.name === state.mapName)
    if (!map) throw new RoomError("The replay of this match is not available")
    const { fog, unitSet, doctrines } = state.settings
    return createGame(map, { fog: fog ?? false, ...(unitSet === undefined ? {} : { unitSet, doctrines }) })
  }

  private async hello(conn: Connection, token: unknown, _lastSeq: unknown) {
    if (!this.load()) return this.fail(conn, "There is no such match", true)
    const hash = typeof token === "string" && token.length <= 64 ? await sha256(token) : ""
    const m = this.load()!
    const seat = m.match.tokenHashes.indexOf(hash)
    if (seat < 0) return this.fail(conn, "This seat link is not valid", true)
    conn.bind(seat)
    // The view is complete, so a reconnecting client gets a fresh one instead of the events it missed.
    this.send(conn, { t: "welcome", seat, seq: this.seqFor(m), view: playerView(m.state, seat), match: this.info(m) })
    this.sendPresence()
  }

  private command(conn: Connection, id: unknown, command: unknown) {
    const reject = (reason: string) => this.send(conn, { t: "rejected", id: typeof id === "number" ? id : -1, reason })
    const seat = conn.seat()
    if (seat === null) return reject("Send hello first")
    const m = this.load()!
    if (m.match.status !== "running") return reject("The match is over")
    if (seat !== m.state.activeSeat) return reject("It is not your turn")
    if (!isCommand(command)) return reject("Malformed command")
    let reason: string | null
    try {
      reason = validate(m.state, seat, command)
    } catch {
      reason = "Malformed command"
    }
    if (reason) return reject(reason)
    const misses = [...m.match.misses]
    if (command.c === "endTurn") misses[seat] = 0
    this.applyCommand(seat, command, false, misses)
  }

  private applyCommand(seat: number, command: Command, auto: boolean, misses: number[]) {
    const m = this.load()!
    // Luck rolls, then random ids for units built under fog; the log keeps both, so replays match.
    const rolls = [
      ...Array.from({ length: luckRollsNeeded(command) }, rollLuck),
      ...Array.from({ length: idRollsNeeded(m.state, command) }, randomUnitId),
    ]
    const { state, events } = apply(m.state, command, rolls)
    const now = this.host.now()
    const match: MatchRecord = { ...m.match, misses }
    if (state.winner !== null) {
      match.status = "over"
      match.deadline = null
    } else if (events.some((e) => e.e === "turnStarted")) {
      // The engine may pass over a seat routed at the start of its turn (fuel), so the deadline goes to
      // whoever is active now, whatever the events in between.
      match.deadline = match.turnSeconds === null ? null : now + match.turnSeconds * 1000
    }
    const seq = m.seq + 1
    const changed = JSON.stringify(match) !== JSON.stringify(m.match)
    this.host.storage.commit(changed ? match : null, state, { seq, seat, command, rolls, auto, at: now })
    this.current = { match, state, seq }
    if (match.deadline !== m.match.deadline) this.host.setAlarm(match.deadline)
    const info = this.info(this.current)
    for (const conn of this.host.connections()) {
      const s = conn.seat()
      if (s === null) continue
      const seen = eventsFor(m.state, state, events, s)
      const view = playerView(state, s)
      // Under fog another seat's command that a seat saw nothing of sends it nothing, so it cannot count them.
      if (state.settings.fog && s !== seat && seen.length === 0 && JSON.stringify(view) === JSON.stringify(playerView(m.state, s))) continue
      this.send(conn, { t: "events", seq: this.seqFor(this.current), events: seen, view, match: info })
    }
  }

  /** The seq clients see: null under fog, where it would count the other seats' orders. */
  private seqFor(m: StoredMatch): number | null {
    return m.state.settings.fog ? null : m.seq
  }

  private info(m: StoredMatch): MatchInfo {
    const { type, turnSeconds, deadline, misses } = m.match
    return { type, turnSeconds, deadline, misses, now: this.host.now() }
  }

  /** Tells every seated socket which seats are connected, leaving out `closing`. */
  private sendPresence(closing?: Connection) {
    const m = this.load()
    if (!m) return
    const open = this.host.connections().filter((c) => c.id !== closing?.id && c.seat() !== null)
    const connected = m.state.players.map((_, seat) => open.some((c) => c.seat() === seat))
    for (const conn of open) this.send(conn, { t: "presence", connected })
  }

  private send(conn: Connection, msg: ServerMessage<GameState>) {
    try {
      conn.send(JSON.stringify(msg))
    } catch {
      // The socket is closing; its close handler updates presence.
    }
  }

  private fail(conn: Connection, reason: string, close = false) {
    this.send(conn, { t: "error", reason })
    if (close) conn.close(4000, reason)
  }
}

const isInt = (v: unknown): v is number => Number.isInteger(v)
const isTile = (v: unknown): v is Tile => typeof v === "object" && v !== null && isInt((v as Tile).col) && isInt((v as Tile).row)

/**
 * Checks the shape of every field a command may carry, so the engine only sees integers where it
 * expects tiles and ids. Command and action names are left to the engine, which rejects unknown ones,
 * so commands added in later milestones pass through unchanged.
 */
function isCommand(v: unknown): v is Command {
  if (typeof v !== "object" || v === null) return false
  const c = v as Record<string, unknown>
  if (typeof c.c !== "string") return false
  if ("unit" in c && !isInt(c.unit)) return false
  if ("at" in c && !isTile(c.at)) return false
  if ("type" in c && typeof c.type !== "string") return false
  if ("path" in c && !(Array.isArray(c.path) && c.path.length <= MAX_PATH_LENGTH && c.path.every(isTile))) return false
  if (!("action" in c)) return true
  const a = c.action as Record<string, unknown>
  if (typeof a !== "object" || a === null || typeof a.a !== "string") return false
  if ("target" in a && !isTile(a.target)) return false
  if ("drops" in a) {
    const drops = a.drops
    if (!Array.isArray(drops) || drops.length > 8) return false
    if (!drops.every((d) => typeof d === "object" && d !== null && isInt(d.unit) && isTile(d.to))) return false
  }
  return true
}

/** A luck roll from 0 to 9, each equally likely, from the platform's cryptographic random source. */
function rollLuck(): number {
  const byte = new Uint8Array(1)
  do crypto.getRandomValues(byte)
  while (byte[0] >= 250)
  return byte[0] % 10
}

/** A random unit id from 1 to MAX_UNIT_ID, for a unit built under fog. */
function randomUnitId(): number {
  return (crypto.getRandomValues(new Uint32Array(1))[0] % MAX_UNIT_ID) + 1
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_")
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}
