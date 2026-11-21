// Types for docs/specs/data/rules-v1.json with docs/specs/data/drones-v1-draft.json merged over it, and
// the constants of docs/specs/02-game-rules.md and 06-drones-and-doctrines.md the data files do not hold.
import rulesV1 from "../../../docs/specs/data/rules-v1.json"
import dronesV1 from "../../../docs/specs/data/drones-v1-draft.json"
import type { UnitSet } from "@game/protocol"

export type UnitClass = "foot" | "vehicle" | "heli" | "plane" | "ship" | "drone"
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
  /** Its attacks deal less damage to targets near a Jammer of the target's owner. */
  jammable?: boolean
  /** Destroyed by its own attack (the Naval Drone). */
  oneWay?: boolean
  /** Can attack a submerged Submarine, as Cruisers and Submarines can. */
  canAttackSubmerged?: boolean
  /** Jams every tile within this hex distance of itself (the Jammer). */
  jamRadius?: number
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
  /** The formula's `attack` term for a jammed attack. */
  jamming: { attack: number }
  /** By doctrine id: the units a seat with that doctrine may build. */
  doctrines: Record<string, { name: string; units: string[] }>
}

const base = rulesV1 as unknown as Rules
const drones = dronesV1 as unknown as Pick<Rules, "units" | "damage" | "jamming" | "doctrines">

/** The base rules with the drone draft merged over them: its units added and its damage rows merged per attacker. */
export const rules: Rules = {
  ...base,
  units: { ...base.units, ...drones.units },
  damage: Object.fromEntries(
    [...new Set([...Object.keys(base.damage), ...Object.keys(drones.damage)])].map((id) => [id, { ...base.damage[id], ...drones.damage[id] }]),
  ),
  jamming: drones.jamming,
  doctrines: drones.doctrines,
}

/** Every unit type of the Classic unit set, the 18 base units. Map files may pre-deploy only these. */
export const ENABLED_UNITS = Object.keys(base.units)

export const UNIT_SETS: UnitSet[] = ["classic", "doctrines"]

/** Units with the Supply order; they also resupply adjacent units at the start of their owner's turn. */
export const SUPPLIERS = ["SUP"]
/** Transports that resupply their cargo at the start of their owner's turn. */
export const CARGO_SUPPLIERS = ["CRU"]
/** Base units that can attack a submerged Submarine; units with `canAttackSubmerged` also can. */
export const SUB_HUNTERS = ["CRU", "SUB"]
/** Classes that pay daily fuel upkeep and are destroyed at 0 fuel. */
export const UPKEEP_CLASSES: UnitClass[] = ["heli", "plane", "ship", "drone"]

/** Under fog, ground and sea units on these terrains are seen only by a player with a unit next to them. */
export const HIDING_TERRAIN = ["woods", "reef"]
/** Classes that terrain never hides. */
export const AIR_CLASSES: UnitClass[] = ["heli", "plane", "drone"]
/** Extra vision for a foot unit standing on a Mountain. */
export const MOUNTAIN_VISION_BONUS = 3

export const PROPERTY_TYPES: PropertyType[] = ["hq", "city", "factory", "airport", "port"]

/** Unit classes each property repairs and resupplies. */
export const SERVICES: Record<PropertyType, UnitClass[]> = {
  hq: ["foot", "vehicle", "drone"],
  city: ["foot", "vehicle", "drone"],
  factory: ["foot", "vehicle", "drone"],
  airport: ["heli", "plane"],
  port: ["ship"],
}

export const CAPTURE_POINTS = 20
export const MAX_HP = 100

export function shownHp(hp: number): number {
  return Math.ceil(hp / 10)
}
