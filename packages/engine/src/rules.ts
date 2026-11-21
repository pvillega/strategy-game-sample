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
  /** Fuel per day while submerged; only units that can dive have it. */
  fuelPerDayHidden?: number
  canCapture?: boolean
  cargo?: { capacity: number; classes: UnitClass[] }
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

/** Every unit type of the Classic unit set. */
export const ENABLED_UNITS = Object.keys(rules.units)

/** Units with the Supply order; they also resupply adjacent units at the start of their owner's turn. */
export const SUPPLIERS = ["SUP"]
/** Transports that resupply their cargo at the start of their owner's turn. */
export const CARGO_SUPPLIERS = ["CRU"]
/** The only units that can attack a submerged Submarine. */
export const SUB_HUNTERS = ["CRU", "SUB"]
/** Classes that pay daily fuel upkeep and are destroyed at 0 fuel. */
export const UPKEEP_CLASSES: UnitClass[] = ["heli", "plane", "ship"]

/** Under fog, ground and sea units on these terrains are seen only by a player with a unit next to them. */
export const HIDING_TERRAIN = ["woods", "reef"]
/** Classes that terrain never hides. */
export const AIR_CLASSES: UnitClass[] = ["heli", "plane"]
/** Extra vision for a foot unit standing on a Mountain. */
export const MOUNTAIN_VISION_BONUS = 3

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
