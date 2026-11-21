// The Worker: HTTP routes to create a match and open its WebSocket, and the MatchRoom Durable Object.
// Static assets (the built web client) are served by the assets binding before this code runs.
import { DurableObject } from "cloudflare:workers"
import type { CreateMatchRequest, CreateMatchResponse } from "@game/protocol"
import type { GameState } from "@game/engine"
import { Room, RoomError, type Connection, type LogEntry, type MatchRecord, type RoomStorage, type StoredMatch } from "./room"

export interface Env {
  MATCH_ROOM: DurableObjectNamespace<MatchRoom>
  ASSETS: Fetcher
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === "/api/matches" && request.method === "POST") {
      let body: CreateMatchRequest
      try {
        body = await request.json()
      } catch {
        return json({ error: "Body must be JSON" }, 400)
      }
      const id = env.MATCH_ROOM.newUniqueId()
      const room = env.MATCH_ROOM.get(id)
      const res = await room.fetch("https://room/create", { method: "POST", body: JSON.stringify(body) })
      if (!res.ok) return res
      const { tokens } = (await res.json()) as { tokens: string[] }
      return json({ matchId: id.toString(), tokens } satisfies CreateMatchResponse, 201)
    }
    const m = url.pathname.match(/^\/api\/matches\/([0-9a-f]{64})\/(ws|stats|replay)$/)
    if (m) {
      let id: DurableObjectId
      try {
        id = env.MATCH_ROOM.idFromString(m[1])
      } catch {
        return json({ error: "No such match" }, 404)
      }
      return env.MATCH_ROOM.get(id).fetch(new Request(`https://room/${m[2]}`, request))
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "Not found" }, 404)
    // /m/<matchId> and anything else: the single-page client.
    return env.ASSETS.fetch(new Request(new URL("/", url), request))
  },
} satisfies ExportedHandler<Env>

/** The seat a socket proved, kept in its attachment so it survives hibernation. */
interface Attachment {
  seat: number | null
}

class SocketConnection implements Connection {
  constructor(readonly id: WebSocket) {}
  seat() {
    return (this.id.deserializeAttachment() as Attachment | null)?.seat ?? null
  }
  bind(seat: number) {
    this.id.serializeAttachment({ seat } satisfies Attachment)
  }
  send(data: string) {
    this.id.send(data)
  }
  close(code: number, reason: string) {
    this.id.close(code, reason)
  }
}

class SqlStorage implements RoomStorage {
  constructor(private storage: DurableObjectStorage) {
    storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS match (id INTEGER PRIMARY KEY CHECK (id = 0), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 0), seq INTEGER NOT NULL, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS start (id INTEGER PRIMARY KEY CHECK (id = 0), state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY, seat INTEGER NOT NULL, command TEXT NOT NULL, rolls TEXT NOT NULL, auto INTEGER NOT NULL, at INTEGER NOT NULL);
    `)
  }

  load(): StoredMatch | null {
    const match = this.storage.sql.exec<{ data: string }>("SELECT data FROM match").toArray()[0]
    const snap = this.storage.sql.exec<{ seq: number; state: string }>("SELECT seq, state FROM snapshot").toArray()[0]
    if (!match || !snap) return null
    return { match: JSON.parse(match.data), state: JSON.parse(snap.state), seq: snap.seq }
  }

  create(match: MatchRecord, state: GameState) {
    this.storage.transactionSync(() => {
      this.storage.sql.exec("INSERT INTO match (id, data) VALUES (0, ?)", JSON.stringify(match))
      this.storage.sql.exec("INSERT INTO snapshot (id, seq, state) VALUES (0, 0, ?)", JSON.stringify(state))
      this.storage.sql.exec("INSERT INTO start (id, state) VALUES (0, ?)", JSON.stringify(state))
    })
  }

  commit(match: MatchRecord | null, state: GameState, e: LogEntry) {
    this.storage.transactionSync(() => {
      if (match) this.storage.sql.exec("UPDATE match SET data = ? WHERE id = 0", JSON.stringify(match))
      this.storage.sql.exec("UPDATE snapshot SET seq = ?, state = ? WHERE id = 0", e.seq, JSON.stringify(state))
      this.storage.sql.exec(
        "INSERT INTO log (seq, seat, command, rolls, auto, at) VALUES (?, ?, ?, ?, ?, ?)",
        e.seq,
        e.seat,
        JSON.stringify(e.command),
        JSON.stringify(e.rolls),
        e.auto ? 1 : 0,
        e.at,
      )
    })
  }

  start(): GameState | null {
    const row = this.storage.sql.exec<{ state: string }>("SELECT state FROM start").toArray()[0]
    return row ? JSON.parse(row.state) : null
  }

  log(): LogEntry[] {
    return this.storage.sql
      .exec<{ seq: number; seat: number; command: string; rolls: string; auto: number; at: number }>(
        "SELECT seq, seat, command, rolls, auto, at FROM log ORDER BY seq",
      )
      .toArray()
      .map((r) => ({ seq: r.seq, seat: r.seat, command: JSON.parse(r.command), rolls: JSON.parse(r.rolls), auto: r.auto === 1, at: r.at }))
  }
}

export class MatchRoom extends DurableObject<Env> {
  private room: Room

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const storage = new SqlStorage(ctx.storage)
    this.room = new Room({
      storage,
      connections: () => ctx.getWebSockets().map((ws) => new SocketConnection(ws)),
      setAlarm: (at) => void (at === null ? ctx.storage.deleteAlarm() : ctx.storage.setAlarm(at)),
      now: () => Date.now(),
    })
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    try {
      if (path === "/create") return json({ tokens: await this.room.create(await request.json()) })
      if (!this.room.exists()) return json({ error: "No such match" }, 404)
      if (path === "/stats") return json(this.room.stats())
      if (path === "/replay") return json(this.room.replay())
      if (path === "/ws") {
        if (request.headers.get("Upgrade") !== "websocket") return json({ error: "Expected a WebSocket upgrade" }, 426)
        const pair = new WebSocketPair()
        // Hibernatable: the room can be evicted from memory while sockets stay open.
        this.ctx.acceptWebSocket(pair[1])
        pair[1].serializeAttachment({ seat: null } satisfies Attachment)
        return new Response(null, { status: 101, webSocket: pair[0] })
      }
    } catch (e) {
      if (e instanceof RoomError) return json({ error: e.message }, 400)
      throw e
    }
    return json({ error: "Not found" }, 404)
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    await this.room.message(new SocketConnection(ws), typeof message === "string" ? message : new TextDecoder().decode(message))
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    this.room.closed(new SocketConnection(ws))
    try {
      ws.close(code, reason)
    } catch {
      // Already closed.
    }
  }

  async webSocketError(ws: WebSocket) {
    this.room.closed(new SocketConnection(ws))
  }

  async alarm() {
    this.room.alarm()
  }
}
