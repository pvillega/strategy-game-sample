// Commands and events shared by the engine, the browser, and (from milestone 2) the server.
// See docs/specs/04-multiplayer-architecture.md. Milestones 1 and 3 cover the full roster without fog;
// delete arrives with a later milestone.

/** A hex tile in the row-shifted layout of docs/specs/02-game-rules.md. */
export type Tile = { col: number; row: number }

export type UnitId = number
export type UnitTypeId = string

export type Command =
  /** `path` starts on the unit's own tile; a path of one tile is a zero-tile move. */
  | { c: "order"; unit: UnitId; path: Tile[]; action: Action }
  | { c: "build"; at: Tile; type: UnitTypeId }
  | { c: "endTurn" }
  /** The active seat leaves the match; treated as a rout. The server also uses it for a forfeit. */
  | { c: "resign" }

export type Action =
  | { a: "wait" }
  | { a: "capture" }
  | { a: "load" }
  | { a: "join" }
  | { a: "supply" }
  | { a: "dive" }
  | { a: "surface" }
  | { a: "attack"; target: Tile }
  /** Each drop puts one cargo unit on a different tile next to where the transport ends its move. */
  | { a: "unload"; drops: { unit: UnitId; to: Tile }[] }

export type EliminationReason = "hq" | "rout" | "resign"

export type GameEvent =
  | { e: "moved"; unit: UnitId; path: Tile[] }
  | { e: "attacked"; attacker: UnitId; defender: UnitId; damage: number; hp: number; counter: boolean }
  /** `reason` is absent for combat; "fuel" when an air or sea unit ran out of fuel; "transport" for cargo lost with its transport. */
  | { e: "destroyed"; unit: UnitId; reason?: "fuel" | "transport" }
  | { e: "captureProgress"; at: Tile; points: number }
  | { e: "captured"; at: Tile; seat: number }
  | { e: "joined"; unit: UnitId; into: UnitId; hp: number; refund: number }
  | { e: "loaded"; unit: UnitId; into: UnitId }
  | { e: "unloaded"; unit: UnitId; from: UnitId; to: Tile }
  /** A Supply order refilled the fuel and ammo of these units. */
  | { e: "supplied"; unit: UnitId; units: UnitId[] }
  /** Start-of-turn resupply by properties, Supply Trucks, and Cruisers refilled these units. */
  | { e: "resupplied"; units: UnitId[] }
  | { e: "submerged"; unit: UnitId; submerged: boolean }
  | { e: "built"; unit: UnitId; type: UnitTypeId; at: Tile; cost: number }
  | { e: "repaired"; unit: UnitId; hp: number; cost: number }
  | { e: "turnStarted"; seat: number; day: number; income: number }
  | { e: "eliminated"; seat: number; reason: EliminationReason }
  | { e: "matchOver"; winner: number }

// ---- Online matches (milestone 2): JSON messages over one WebSocket per player per match ----

export type MatchType = "live" | "byTurn"

export type ClientMessage =
  /** Sent first on every connection. `lastSeq` is the last `seq` the client saw, or -1. */
  | { t: "hello"; token: string; lastSeq: number }
  /** `id` is chosen by the client and echoed in `rejected`. */
  | { t: "command"; id: number; command: Command }

/** Match facts outside the game state: the turn deadline and the misses that count toward a forfeit. */
export interface MatchInfo {
  type: MatchType
  /** Seconds per turn, or null for no deadline. */
  turnSeconds: number | null
  /** When the active seat's turn ends by itself, in ms since the epoch on the server clock; null when there is none. */
  deadline: number | null
  /** Deadlines missed in a row by each seat; two in a row forfeit the match. */
  misses: number[]
  /** The server clock when the message was sent, so clients can correct for clock skew. */
  now: number
}

/** `View` is the engine's `GameState` as the receiving seat may see it. */
export type ServerMessage<View = unknown> =
  | { t: "welcome"; seat: number; seq: number; view: View; match: MatchInfo }
  /** The seat's share of one applied command's events, and the view after it. */
  | { t: "events"; seq: number; events: GameEvent[]; view: View; match: MatchInfo }
  | { t: "rejected"; id: number; reason: string }
  | { t: "presence"; connected: boolean[] }
  /** The connection cannot continue, such as an unknown match or seat token. */
  | { t: "error"; reason: string }

/** `POST /api/matches` request and response. */
export interface CreateMatchRequest {
  /** A built-in map by name, such as "Coral Strait" (the default) or "Twin Rivers". */
  map?: string
  type: MatchType
  /** Defaults to 600 for live and 86,400 for by turn; null for no deadline. */
  turnSeconds?: number | null
}

export interface CreateMatchResponse {
  matchId: string
  /** One secret token per seat, in seat order. Seat links are `/m/<matchId>#<token>`. */
  tokens: string[]
}
