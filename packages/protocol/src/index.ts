// Commands and events shared by the engine, the browser, and (from milestone 2) the server.
// See docs/specs/04-multiplayer-architecture.md. Milestone 1 covers the land game only;
// load, unload, supply, dive, surface, delete, and resign arrive with later milestones.

/** A hex tile in the row-shifted layout of docs/specs/02-game-rules.md. */
export type Tile = { col: number; row: number }

export type UnitId = number
export type UnitTypeId = string

export type Command =
  /** `path` starts on the unit's own tile; a path of one tile is a zero-tile move. */
  | { c: "order"; unit: UnitId; path: Tile[]; action: Action }
  | { c: "build"; at: Tile; type: UnitTypeId }
  | { c: "endTurn" }

export type Action =
  | { a: "wait" }
  | { a: "capture" }
  | { a: "join" }
  | { a: "attack"; target: Tile }

export type EliminationReason = "hq" | "rout"

export type GameEvent =
  | { e: "moved"; unit: UnitId; path: Tile[] }
  | { e: "attacked"; attacker: UnitId; defender: UnitId; damage: number; hp: number; counter: boolean }
  | { e: "destroyed"; unit: UnitId }
  | { e: "captureProgress"; at: Tile; points: number }
  | { e: "captured"; at: Tile; seat: number }
  | { e: "joined"; unit: UnitId; into: UnitId; hp: number; refund: number }
  | { e: "built"; unit: UnitId; type: UnitTypeId; at: Tile; cost: number }
  | { e: "repaired"; unit: UnitId; hp: number; cost: number }
  | { e: "turnStarted"; seat: number; day: number; income: number }
  | { e: "eliminated"; seat: number; reason: EliminationReason }
  | { e: "matchOver"; winner: number }
