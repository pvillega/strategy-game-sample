// Types for docs/specs/data/rules-v1.json, and the constants of docs/specs/02-game-rules.md
// that the data file does not hold.
import rulesV1 from "../../../docs/specs/data/rules-v1.json"

export type UnitClass = "foot" | "vehicle" | "heli" | "plane" | "ship"
export type MoveType = "foot" | "boots" | "treads" | "tires" | "sea" | "lander" | "air"
export type PropertyType = "hq" | "city" | "factory" | "airport" | "port"

export interface UnitType {
  name: string
  class: UnitClass
  builtAt: PropertyType
  cost: number
  move: number
  moveType: MoveType
  vision: number
  /** [min, max] hex distance, or null for unarmed units. */
  range: [number, number] | null
  /** Primary-weapon shots, or null when the unit's only weapon never runs out. */
  ammo: number | null
  fuel: number
  fuelPerDay: number
  canCapture?: boolean
}

export interface Terrain {
  name: string
  defense: number
  moveCost: Partial<Record<MoveType, number>>
}

export interface Rules {
  version: number
  units: Record<string, UnitType>
  terrain: Record<string, Terrain>
  /** damage[attacker][defender] = [primary, secondary] base damage; null where that weapon cannot hit. */
  damage: Record<string, Record<string, [number | null, number | null]>>
}

export const rules: Rules = rulesV1 as unknown as Rules

/** Milestone 1 plays the land game only; milestone 3 enables the rest of the roster. */
export const ENABLED_UNITS = ["INF", "BZK", "SCT", "LTK", "HTK", "ART", "RKT", "FLK"]

export const PROPERTY_TYPES: PropertyType[] = ["hq", "city", "factory", "airport", "port"]

/** Unit classes each property repairs and resupplies. */
export const SERVICES: Record<PropertyType, UnitClass[]> = {
  hq: ["foot", "vehicle"],
  city: ["foot", "vehicle"],
  factory: ["foot", "vehicle"],
  airport: ["heli", "plane"],
  port: ["ship"],
}

export const CAPTURE_POINTS = 20
export const MAX_HP = 100

export function shownHp(hp: number): number {
  return Math.ceil(hp / 10)
}
