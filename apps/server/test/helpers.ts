// Test helpers: create matches, edit stored state, and talk to the room over real WebSockets.
import { env, exports } from "cloudflare:workers"
import { evictDurableObject, runInDurableObject } from "cloudflare:test"
import { expect } from "vitest"
import type { Command, CreateMatchResponse, ServerMessage } from "@game/protocol"
import type { GameState } from "@game/engine"

export type Msg = ServerMessage<GameState>

/** Creates a match, on Twin Rivers unless `body` names another map. */
export async function createMatch(body: object = { type: "live" }): Promise<CreateMatchResponse> {
  const res = await exports.default.fetch("https://game/api/matches", { method: "POST", body: JSON.stringify({ map: "Twin Rivers", ...body }) })
  expect(res.status).toBe(201)
  return res.json()
}

export const stub = (matchId: string) => env.MATCH_ROOM.get(env.MATCH_ROOM.idFromString(matchId))

/** Edits the stored game state, then evicts the room so it reloads the edit. */
export async function editState(matchId: string, edit: (s: GameState) => void) {
  await runInDurableObject(stub(matchId), (_, state) => {
    const s = JSON.parse(state.storage.sql.exec("SELECT state FROM snapshot").one().state as string) as GameState
    edit(s)
    state.storage.sql.exec("UPDATE snapshot SET state = ?", JSON.stringify(s))
  })
  await evictDurableObject(stub(matchId))
}

/** A client socket with a queue of received messages. */
export async function connect(matchId: string) {
  const res = await exports.default.fetch(`https://game/api/matches/${matchId}/ws`, { headers: { Upgrade: "websocket" } })
  const ws = res.webSocket!
  ws.accept()
  const queue: Msg[] = []
  /** Every message received, in order, including those taken by `next`. */
  const log: Msg[] = []
  const waiters: (() => void)[] = []
  let closed = false
  ws.addEventListener("message", (e: MessageEvent) => {
    const msg = JSON.parse(e.data as string)
    queue.push(msg)
    log.push(msg)
    waiters.shift()?.()
  })
  ws.addEventListener("close", () => {
    closed = true
    waiters.splice(0).forEach((w) => w())
  })
  const client = {
    ws,
    log,
    get closed() {
      return closed
    },
    send(msg: object) {
      ws.send(JSON.stringify(msg))
    },
    /** The next message of one of the types `ts`, skipping others. */
    async next<T extends Msg["t"]>(...ts: T[]): Promise<Extract<Msg, { t: T }>> {
      for (;;) {
        const i = queue.findIndex((m) => (ts as string[]).includes(m.t))
        if (i >= 0) return queue.splice(i, 1)[0] as Extract<Msg, { t: T }>
        if (closed) throw new Error(`closed while waiting for ${ts.join(" or ")}`)
        await new Promise<void>((resolve) => waiters.push(resolve))
      }
    },
    command(id: number, command: Command) {
      ws.send(JSON.stringify({ t: "command", id, command }))
    },
  }
  return client
}

export async function seat(matchId: string, token: string, lastSeq = -1) {
  const c = await connect(matchId)
  c.send({ t: "hello", token, lastSeq })
  const welcome = await c.next("welcome")
  return { c, welcome }
}
