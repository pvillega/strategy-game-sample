// Commands and events shared by the engine, the browser, and (from milestone 2) the server.
// See docs/specs/04-multiplayer-architecture.md. Milestones 1 and 3 cover the full roster without fog;
// delete and resign arrive with later milestones.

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
  | { a: "load" }
  | { a: "join" }
  | { a: "supply" }
  | { a: "dive" }
  | { a: "surface" }
  | { a: "attack"; target: Tile }
  /** Each drop puts one cargo unit on a different tile next to where the transport ends its move. */
  | { a: "unload"; drops: { unit: UnitId; to: Tile }[] }

export type EliminationReason = "hq" | "rout"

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
