// Match state and the rules of docs/specs/02-game-rules.md, including fog of war and each seat's view.
// Pure functions over plain data: the caller passes luck rolls in.
import type { Action, Command, EliminationReason, GameEvent, Tile, UnitSet } from "@game/protocol"
import { distance, neighbours, sameTile } from "./hex"
import { validateMap, type MapFile } from "./map"
import {
  AIR_CLASSES,
  CAPTURE_POINTS,
  CARGO_SUPPLIERS,
  ENABLED_UNITS,
  HIDING_TERRAIN,
  MAX_HP,
  MOUNTAIN_VISION_BONUS,
  SERVICES,
  SUB_HUNTERS,
  SUPPLIERS,
  UNIT_SETS,
  UPKEEP_CLASSES,
  rules,
  shownHp,
  type PropertyType,
  type Terrain,
  type UnitType,
} from "./rules"

export interface Unit {
  id: number
  type: string
  owner: number
  col: number
  row: number
  hp: number
  fuel: number
  ammo: number | null
  ready: boolean
  /** Carried units, on transports only. Cargo is not in `GameState.units` and does not occupy a tile. */
  cargo?: Unit[]
  /** On units that can dive (the Submarine) only. */
  submerged?: boolean
  /** Under fog only: the unit's place in creation order, since ids are random then. Never in a view. */
  serial?: number
}

export interface Property {
  col: number
  row: number
  type: PropertyType
  owner: number | null
  /** Capture points left; reduced only while a capturing unit stays on the property. */
  capture: number
  /** Under fog only: the owner each seat last saw, by seat. Never in a view. */
  known?: (number | null)[]
}

export interface Player {
  /** Null in a view when fog hides another seat's funds; always a number in the full state. */
  funds: number | null
  alive: boolean
  /** Rout applies only once a player has had at least one unit. */
  /** Null in a view when fog hides it: it would tell when another seat built its first unit. */
  hadUnit: boolean | null
}

export interface Settings {
  fundsPerProperty: number
  startingFunds: number
  luck: boolean
  unitCap: number
  /** Absent in matches created before fog of war existed, which play without it. */
  fog?: boolean
  /** Absent means Classic, as in matches created before milestone 5. */
  unitSet?: UnitSet
  /** With the Doctrines unit set: each seat's doctrine id, in seat order. Public to every seat. */
  doctrines?: string[]
}

export interface GameState {
  mapName: string
  width: number
  height: number
  tiles: string[]
  properties: Property[]
  /** Kept in creation order, which is id order. */
  units: Unit[]
  players: Player[]
  settings: Settings
  day: number
  activeSeat: number
  /** Null in a view under fog, where it would count every unit ever built. */
  nextUnitId: number | null
  winner: number | null
}

export const DEFAULT_SETTINGS: Settings = { fundsPerProperty: 1000, startingFunds: 0, luck: true, unitCap: 50, fog: false }

export function createGame(map: MapFile, settings: Partial<Settings> = {}): GameState {
  const errors = validateMap(map)
  if (errors.length > 0) throw new Error(`Invalid map "${map.name}": ${errors.join("; ")}`)
  const unitSetError = validateUnitSet(settings, map.seats)
  if (unitSetError) throw new Error(unitSetError)
  const s: GameState = {
    mapName: map.name,
    width: map.width,
    height: map.height,
    tiles: [...map.tiles],
    properties: map.properties.map((p) => ({ ...p, capture: CAPTURE_POINTS })),
    units: [],
    players: [],
    settings: { ...DEFAULT_SETTINGS, ...settings },
    day: 1,
    activeSeat: 0,
    nextUnitId: 1,
    winner: null,
  }
  for (let seat = 0; seat < map.seats; seat++) {
    s.players.push({ funds: s.settings.startingFunds, alive: true, hadUnit: false })
  }
  // The map is public, so every seat starts out knowing every property's owner.
  if (s.settings.fog) for (const p of s.properties) p.known = s.players.map(() => p.owner)
  for (const u of map.units) addUnit(s, u.type, u.owner, u, true)
  startTurn(s, [])
  return s
}

/** Why the unit set settings are invalid for a map with `seats` seats, or null when they are valid. */
export function validateUnitSet(settings: Pick<Settings, "unitSet" | "doctrines">, seats: number): string | null {
  const { unitSet, doctrines } = settings
  if (unitSet !== undefined && !UNIT_SETS.includes(unitSet)) return `unitSet must be one of ${UNIT_SETS.join(", ")}`
  if (unitSet !== "doctrines") return doctrines === undefined ? null : "doctrines need the Doctrines unit set"
  const ids = Object.keys(rules.doctrines)
  if (!Array.isArray(doctrines) || doctrines.length !== seats || !doctrines.every((d) => ids.includes(d))) {
    return `doctrines must give each of the ${seats} seats one of ${ids.join(", ")}`
  }
  return null
}

// ---- Queries ----

/** The unit types a seat may build: the 18 base units with the Classic unit set, else its doctrine's list. */
export function buildableUnits(s: GameState, seat: number): string[] {
  return s.settings.unitSet === "doctrines" ? rules.doctrines[s.settings.doctrines![seat]].units : ENABLED_UNITS
}

export function unitType(unit: Unit): UnitType {
  return rules.units[unit.type]
}

export function inBounds(s: GameState, { col, row }: Tile): boolean {
  return col >= 0 && col < s.width && row >= 0 && row < s.height
}

export function terrainAt(s: GameState, tile: Tile): Terrain {
  return rules.terrain[s.tiles[tile.row * s.width + tile.col]]
}

export function unitAt(s: GameState, tile: Tile): Unit | undefined {
  return s.units.find((u) => sameTile(u, tile))
}

export function propertyAt(s: GameState, tile: Tile): Property | undefined {
  return s.properties.find((p) => sameTile(p, tile))
}

/** A unit by id, including cargo inside transports. */
export function findUnit(s: GameState, id: number): Unit | undefined {
  for (const unit of s.units) {
    if (unit.id === id) return unit
    const carried = unit.cargo?.find((c) => c.id === id)
    if (carried) return carried
  }
  return undefined
}

export function cargoOf(unit: Unit): Unit[] {
  return unit.cargo ?? []
}

/** Whether the unit may load into the transport: friendly, carries its class, and has room. */
export function canLoad(unit: Unit, transport: Unit): boolean {
  const cargo = unitType(transport).cargo
  return (
    transport !== unit &&
    transport.owner === unit.owner &&
    cargo !== undefined &&
    cargo.classes.includes(unitType(unit).class) &&
    cargoOf(transport).length < cargo.capacity
  )
}

export function canDive(unit: Unit): boolean {
  return unitType(unit).fuelPerDayHidden !== undefined
}

// ---- Vision (fog of war) ----

/**
 * What one seat sees, by tile index `row * width + col`: 0 not seen, 1 within vision, 2 also next to
 * or under one of the seat's units. Next-to (2) is computed with fog off too, for submerged Submarines.
 */
export type Vision = Uint8Array

export function vision(s: GameState, seat: number): Vision {
  const sight = new Uint8Array(s.width * s.height)
  const mark = (col: number, row: number, level: number) => {
    if (col < 0 || col >= s.width || row < 0 || row >= s.height) return
    const k = row * s.width + col
    if (sight[k] < level) sight[k] = level
  }
  for (const unit of s.units) {
    if (unit.owner !== seat) continue
    if (s.settings.fog) {
      const type = unitType(unit)
      const range = type.vision + (type.class === "foot" && s.tiles[unit.row * s.width + unit.col] === "mountain" ? MOUNTAIN_VISION_BONUS : 0)
      for (let row = unit.row - range; row <= unit.row + range; row++) {
        for (let col = unit.col - range - 1; col <= unit.col + range + 1; col++) {
          if (distance(unit, { col, row }) <= range) mark(col, row, 1)
        }
      }
    }
    mark(unit.col, unit.row, 2)
    for (const n of neighbours(unit)) mark(n.col, n.row, 2)
  }
  if (s.settings.fog) for (const p of s.properties) if (p.owner === seat) mark(p.col, p.row, 1)
  return sight
}

/**
 * Whether a seat with this vision would see `unit` standing on `at`, leaving aside that a seat
 * always sees its own units. A submerged Submarine is seen only from next to it, fog or not. Under
 * fog a unit is seen within vision, except a ground or sea unit on Woods or Reef, seen only from next to it.
 */
export function visibleAt(s: GameState, sight: Vision, unit: Unit, at: Tile): boolean {
  const k = at.row * s.width + at.col
  if (unit.submerged) return sight[k] === 2
  if (!s.settings.fog) return true
  if (HIDING_TERRAIN.includes(s.tiles[k]) && !AIR_CLASSES.includes(unitType(unit).class)) return sight[k] === 2
  return sight[k] >= 1
}

/** Whether a seat sees a unit on the map. Pass `sight` from `vision` when checking many units. */
export function unitVisible(s: GameState, seat: number, unit: Unit, sight: Vision = vision(s, seat)): boolean {
  return unit.owner === seat || visibleAt(s, sight, unit, unit)
}

/** Whether a tile is clear of fog for the seat: any unit on it would be seen, except a submerged Submarine. */
export function tileVisible(s: GameState, sight: Vision, tile: Tile): boolean {
  if (!s.settings.fog) return true
  const k = tile.row * s.width + tile.col
  return HIDING_TERRAIN.includes(s.tiles[k]) ? sight[k] === 2 : sight[k] >= 1
}

/**
 * The state as a seat may see it. Without fog: everything except other seats' submerged Submarines
 * that none of the seat's units is next to. Under fog also: only units the seat sees, other seats'
 * transports without their cargo, other seats' funds and the unit counter hidden (null), and each
 * property outside the seat's vision with its last known owner and no capture progress.
 */
export function playerView(s: GameState, seat: number): GameState {
  const sight = vision(s, seat)
  const units = s.units.filter((u) => unitVisible(s, seat, u, sight))
  if (!s.settings.fog) return { ...s, units }
  return {
    ...s,
    // Listed by id, which is random under fog, so the order says nothing about which unit was built first.
    units: units
      .map(({ serial, ...u }) => (u.owner !== seat && u.cargo ? { ...u, cargo: [] } : u.cargo ? { ...u, cargo: u.cargo.map(({ serial, ...c }) => c) } : u))
      .sort((a, b) => a.id - b.id),
    players: s.players.map((p, i) => (i === seat ? p : { ...p, funds: null, hadUnit: null })),
    nextUnitId: null,
    properties: s.properties.map(({ known, ...p }) =>
      p.owner === seat || tileVisible(s, sight, p) || !known ? p : { ...p, owner: known[seat], capture: CAPTURE_POINTS },
    ),
  }
}

/**
 * The events a seat may see of one command that turned `before` into `after`. A unit on the map
 * after the command counts as seen when it is visible then; a unit that left the map (destroyed, or
 * loaded as cargo) when it was visible before. Cargo is seen by its owner, and by everyone without fog.
 * An event is dropped when it names a unit the seat does not see, and unit lists keep only seen units.
 * Under fog, a move shows only the tiles of its path where the seat saw the unit, captures only on
 * tiles the seat saw before or after, an attack on a seen unit by an unseen one names no attacker
 * (null), and other seats' income is hidden (null). Under fog, unit lists and runs of start-of-turn
 * repairs and crashes of other seats' units are ordered by id instead of creation order. A blocked
 * build is told only to the builder and to the owner of the unit that blocked it.
 */
export function eventsFor(before: GameState, after: GameState, events: GameEvent[], seat: number): GameEvent[] {
  const fog = !!after.settings.fog
  const sightBefore = vision(before, seat)
  const sightAfter = vision(after, seat)
  const onMap = (s: GameState, id: number) => s.units.find((u) => u.id === id)
  const seen = (id: number) => {
    const now = onMap(after, id)
    if (now) return unitVisible(after, seat, now, sightAfter)
    const then = onMap(before, id)
    if (then) return unitVisible(before, seat, then, sightBefore)
    const cargo = findUnit(after, id) ?? findUnit(before, id)
    return !fog || !cargo || cargo.owner === seat
  }
  const out: GameEvent[] = []
  for (const e of events) {
    if (e.e === "buildBlocked") {
      if (seat === before.activeSeat || unitAt(after, e.at)?.owner === seat) out.push(e)
      continue
    }
    if (fog && e.e === "moved") {
      const unit = onMap(before, e.unit)!
      const path = unit.owner === seat ? e.path : e.path.filter((t) => visibleAt(before, sightBefore, unit, t))
      if (path.length > 0) out.push({ ...e, path })
      continue
    }
    if (fog && (e.e === "captured" || e.e === "captureProgress")) {
      const k = e.at.row * after.width + e.at.col
      if (sightBefore[k] >= 1 || sightAfter[k] >= 1) out.push(e)
      continue
    }
    if (fog && e.e === "attacked" && seen(e.defender) && !seen(e.attacker!)) {
      out.push({ ...e, attacker: null })
      continue
    }
    const ids = ["unit", "attacker", "defender", "into", "from", "by"].flatMap((k) => (k in e ? [(e as Record<string, unknown>)[k] as number] : []))
    if (!ids.every(seen)) continue
    if (e.e === "supplied" || e.e === "resupplied") {
      const units = e.units.filter(seen)
      if (fog) units.sort((a, b) => a - b)
      if (units.length > 0 || e.e === "supplied") out.push({ ...e, units })
    } else if (fog && e.e === "turnStarted" && e.seat !== seat) {
      out.push({ ...e, income: null })
    } else out.push(e)
  }
  if (fog) {
    // Start of turn repairs, then crashes, each unit in creation order; reorder runs of them by id.
    const owner = (id: number) => (findUnit(before, id) ?? findUnit(after, id))?.owner
    const shuffled = (e: GameEvent) =>
      (e.e === "repaired" || (e.e === "destroyed" && e.reason === "fuel")) && owner(e.unit) !== seat ? e.e : null
    for (let i = 0; i < out.length; ) {
      const kind = shuffled(out[i])
      let j = i + 1
      while (kind && j < out.length && shuffled(out[j]) === kind) j++
      if (j - i > 1) out.splice(i, j - i, ...out.slice(i, j).sort((a, b) => (a as { unit: number }).unit - (b as { unit: number }).unit))
      i = j
    }
  }
  return out
}

/** Units a player owns, counting cargo, for the unit cap. */
export function unitCount(s: GameState, seat: number): number {
  return s.units.filter((u) => u.owner === seat).reduce((n, u) => n + 1 + cargoOf(u).length, 0)
}

/** Friendly units next to `at` that a Supply order from there would refill. */
export function supplyTargets(s: GameState, unit: Unit, at: Tile): Unit[] {
  return s.units.filter((u) => u.owner === unit.owner && u.id !== unit.id && distance(u, at) === 1)
}

export interface Reach {
  cost: number
  /** Index of the previous tile on the cheapest path, or -1 at the start. */
  from: number
}

/** Every tile the unit can pass through this turn, keyed by `row * width + col`, with the cheapest path to it. */
export function reachable(s: GameState, unit: Unit): Map<number, Reach> {
  const type = unitType(unit)
  const budget = Math.min(type.move, unit.fuel)
  const key = (t: Tile) => t.row * s.width + t.col
  const result = new Map<number, Reach>([[key(unit), { cost: 0, from: -1 }]])
  const open: Tile[] = [{ col: unit.col, row: unit.row }]
  while (open.length > 0) {
    open.sort((a, b) => result.get(key(a))!.cost - result.get(key(b))!.cost)
    const tile = open.shift()!
    const here = result.get(key(tile))!
    for (const next of neighbours(tile)) {
      if (!inBounds(s, next)) continue
      const step = terrainAt(s, next).moveCost[type.moveType]
      if (step === undefined) continue
      const occupant = unitAt(s, next)
      if (occupant && occupant.owner !== unit.owner) continue
      const cost = here.cost + step
      if (cost > budget) continue
      const known = result.get(key(next))
      if (known && known.cost <= cost) continue
      if (!known) open.push(next)
      result.set(key(next), { cost, from: key(tile) })
    }
  }
  return result
}

/** The cheapest path from the unit to a tile in its reach, starting on the unit's own tile. */
export function pathTo(s: GameState, reach: Map<number, Reach>, tile: Tile): Tile[] | null {
  let k = tile.row * s.width + tile.col
  if (!reach.has(k)) return null
  const path: Tile[] = []
  while (k !== -1) {
    path.unshift({ col: k % s.width, row: Math.floor(k / s.width) })
    k = reach.get(k)!.from
  }
  return path
}

/**
 * Whether the unit may end its move on the tile: empty, its own tile, or a friendly unit it can join or
 * load into; and never, for a drone-class unit, a property owned by another player.
 */
export function canEndOn(s: GameState, unit: Unit, tile: Tile): boolean {
  const occupant = unitAt(s, tile)
  return mayStandOn(s, unit, tile) && (!occupant || occupant === unit || canJoin(unit, occupant) || canLoad(unit, occupant))
}

/** False only for a drone-class unit on a property owned by another player. */
function mayStandOn(s: GameState, unit: Unit, tile: Tile): boolean {
  const owner = unitType(unit).class === "drone" ? propertyAt(s, tile)?.owner : undefined
  return owner === undefined || owner === null || owner === unit.owner
}

function canJoin(unit: Unit, into: Unit): boolean {
  return (
    into !== unit &&
    into.owner === unit.owner &&
    into.type === unit.type &&
    shownHp(into.hp) < 10 &&
    cargoOf(unit).length === 0 &&
    cargoOf(into).length === 0
  )
}

/** Whether the attacker has a usable weapon against the defender; against a submerged Submarine only CRU, SUB, and the Naval Drone have one. */
function canHit(attacker: Unit, defender: Unit): boolean {
  if (defender.submerged && !SUB_HUNTERS.includes(attacker.type) && !unitType(attacker).canAttackSubmerged) return false
  return weapon(attacker.type, attacker.ammo, defender.type) !== null
}

function weapon(attackerType: string, ammo: number | null, defenderType: string) {
  const values = rules.damage[attackerType]?.[defenderType]
  if (!values) return null
  const [primary, secondary] = values
  if (primary !== null && (ammo === null || ammo > 0)) return { base: primary, primary: true }
  if (secondary !== null) return { base: secondary, primary: false }
  return null
}

/**
 * Damage by the v1 formula with defense at 100:
 * floor((base × attack + luck × 100) × attackerShownHP × (100 − stars × defenderShownHP) / 100000), which
 * with `attack` at 100 (the default; 50 when jammed) is floor((base + luck) × attackerShownHP × (100 − stars × defenderShownHP) / 1000).
 * Units with the `air` move type get no stars. Returns null when the attacker has no usable weapon
 * against the defender. `ammo` defaults to full.
 */
export function combatDamage(
  attacker: { type: string; hp: number; ammo?: number | null },
  defender: { type: string; hp: number },
  defenderTerrain: string,
  luck: number,
  attack = 100,
): number | null {
  const ammo = attacker.ammo === undefined ? rules.units[attacker.type].ammo : attacker.ammo
  const w = weapon(attacker.type, ammo, defender.type)
  if (!w) return null
  const stars = rules.units[defender.type].moveType === "air" ? 0 : rules.terrain[defenderTerrain].defense
  const damage = Math.floor(((w.base * attack + luck * 100) * shownHp(attacker.hp) * (100 - stars * shownHp(defender.hp))) / 100000)
  return Math.max(0, damage)
}

/**
 * Whether the attacker's fire at the defender is jammed: the attacker is jammable and the defender stands
 * within the jam radius of a Jammer its owner has on the map. In a view, only Jammers the seat sees count.
 */
export function jammed(s: GameState, attacker: Unit, defender: Unit): boolean {
  return (
    !!unitType(attacker).jammable &&
    s.units.some((u) => u.owner === defender.owner && unitType(u).jamRadius !== undefined && distance(u, defender) <= unitType(u).jamRadius!)
  )
}

function damageOn(s: GameState, attacker: Unit, defender: Unit, luck: number): number | null {
  const attack = jammed(s, attacker, defender) ? rules.jamming.attack : 100
  return combatDamage(attacker, defender, s.tiles[defender.row * s.width + defender.col], luck, attack)
}

function isDirect(type: UnitType): boolean {
  return type.range !== null && type.range[1] === 1
}

/** Enemy units the unit could attack after moving to `from`; `moved` is whether the move was more than zero tiles. */
export function attackTargets(s: GameState, unit: Unit, from: Tile, moved: boolean): Unit[] {
  const type = unitType(unit)
  if (!type.range || (moved && !isDirect(type))) return []
  const [min, max] = type.range
  return s.units.filter((target) => {
    if (target.owner === unit.owner) return false
    const d = distance(from, target)
    return d >= min && d <= max && canHit(unit, target)
  })
}

export interface DamagePreview {
  min: number
  max: number
  /** Counterattack damage range, or null when the defender cannot or may not fire back. */
  counter: { min: number; max: number } | null
}

/**
 * Whether a surviving defender counterattacks: the attack came from distance 1, the defender is a direct
 * unit with a usable weapon, and neither side is one-way. A one-way attacker is gone; a one-way defender
 * (the Naval Drone) attacks only by spending itself, which is its own order.
 */
function firesBack(attacker: Unit, defender: Unit): boolean {
  return (
    distance(attacker, defender) === 1 &&
    isDirect(unitType(defender)) &&
    !unitType(attacker).oneWay &&
    !unitType(defender).oneWay &&
    canHit(defender, attacker)
  )
}

/** Damage range for an attack from `from`, over every luck roll (or luck 0 with luck off). */
export function damagePreview(s: GameState, attacker: Unit, from: Tile, defender: Unit): DamagePreview | null {
  const maxLuck = s.settings.luck ? 9 : 0
  const moved = { ...attacker, col: from.col, row: from.row }
  const min = damageOn(s, moved, defender, 0)
  const max = damageOn(s, moved, defender, maxLuck)
  if (min === null || max === null) return null
  let counter: DamagePreview["counter"] = null
  if (firesBack(moved, defender) && defender.hp - min > 0) {
    const at = (hp: number, luck: number) => damageOn(s, { ...defender, hp }, moved, luck)
    const low = at(Math.max(1, defender.hp - max), 0)
    const high = at(defender.hp - min, maxLuck)
    if (low !== null && high !== null) counter = { min: defender.hp - max > 0 ? low : 0, max: high }
  }
  return { min, max, counter }
}

/** How many luck rolls (0 to 9 each) `apply` consumes for a command. */
export function luckRollsNeeded(command: Command): number {
  return command.c === "order" && command.action.a === "attack" ? 2 : 0
}

/**
 * How many random unit ids (1 to MAX_UNIT_ID each) `apply` consumes for a command, passed in `rolls`
 * after any luck rolls: one for a build under fog, so ids reveal no build count or order.
 */
export function idRollsNeeded(s: GameState, command: Command): number {
  return s.settings.fog && command.c === "build" ? 1 : 0
}

// ---- Validation ----

/** Returns why the command is not allowed, or null when it is. */
export function validate(s: GameState, seat: number, command: Command): string | null {
  if (s.winner !== null) return "The match is over"
  if (seat !== s.activeSeat) return "It is not your turn"
  switch (command.c) {
    case "endTurn":
    case "resign":
      return null
    // Orders and builds are judged on what the seat sees, so a refusal never reveals a hidden unit: under
    // fog any unit out of sight, and with or without fog a submerged Submarine. A path into a hidden unit
    // ends in an ambush and a build onto one is blocked; see apply.
    case "build":
      return validateBuild(playerView(s, seat), seat, command.at, command.type)
    case "order":
      return validateOrder(playerView(s, seat), seat, command.unit, command.path, command.action)
    default:
      return "Unknown command"
  }
}

function validateBuild(s: GameState, seat: number, at: Tile, typeId: string): string | null {
  const property = propertyAt(s, at)
  if (!property || property.owner !== seat) return "You do not own a property there"
  const type = rules.units[typeId]
  if (!type || !buildableUnits(s, seat).includes(typeId)) return `Unit type ${typeId} is not available`
  if (type.builtAt !== property.type) return `${type.name} cannot be built at a ${property.type}`
  if (unitAt(s, at)) return "The property is occupied"
  if (s.players[seat].funds! < type.cost) return "Not enough funds"
  if (unitCount(s, seat) >= s.settings.unitCap) return "Unit cap reached"
  return null
}

function validateOrder(s: GameState, seat: number, unitId: number, path: Tile[], action: Action): string | null {
  const unit = s.units.find((u) => u.id === unitId)
  if (!unit || unit.owner !== seat) return "You have no such unit"
  if (!unit.ready) return "The unit has already acted"
  if (path.length === 0 || !sameTile(path[0], unit)) return "The path must start on the unit's tile"
  const type = unitType(unit)
  let cost = 0
  for (let i = 1; i < path.length; i++) {
    const tile = path[i]
    if (!inBounds(s, tile) || distance(path[i - 1], tile) !== 1) return "The path is not a chain of adjacent tiles"
    const step = terrainAt(s, tile).moveCost[type.moveType]
    if (step === undefined) return `${type.name} cannot enter ${terrainAt(s, tile).name}`
    const occupant = unitAt(s, tile)
    if (occupant && occupant.owner !== seat) return "The path is blocked by an enemy unit"
    cost += step
  }
  if (cost > type.move) return "The path costs more than the unit's movement"
  if (cost > unit.fuel) return "Not enough fuel"

  const end = path[path.length - 1]
  const occupant = unitAt(s, end)
  if (action.a === "join") {
    if (!occupant || !canJoin(unit, occupant)) return "There is no damaged unit of the same type to join"
    return null
  }
  if (action.a === "load") {
    if (!occupant || !canLoad(unit, occupant)) return "There is no friendly transport with room for this unit"
    return null
  }
  if (occupant && occupant !== unit) return "The destination is occupied"
  if (!mayStandOn(s, unit, end)) return `${type.name} cannot end its move on another player's property`
  switch (action.a) {
    case "wait":
      return null
    case "supply":
      if (!SUPPLIERS.includes(unit.type)) return `${type.name} cannot supply`
      if (supplyTargets(s, unit, end).length === 0) return "There are no friendly units next to it"
      return null
    case "dive":
    case "surface":
      if (!canDive(unit)) return `${type.name} cannot dive`
      if ((action.a === "dive") === !!unit.submerged) return action.a === "dive" ? "Already submerged" : "Already surfaced"
      return null
    case "unload":
      return validateUnload(s, unit, end, action.drops)
    case "capture": {
      const property = propertyAt(s, end)
      if (!type.canCapture) return `${type.name} cannot capture`
      if (!property || property.owner === seat) return "There is no enemy or neutral property to capture"
      return null
    }
    case "attack": {
      const target = unitAt(s, action.target)
      if (!target || target.owner === seat) return "There is no enemy unit there"
      if (!attackTargets(s, unit, end, path.length > 1).includes(target)) return "The target cannot be attacked from there"
      return null
    }
    default:
      return "Unknown action"
  }
}

function validateUnload(s: GameState, transport: Unit, end: Tile, drops: { unit: number; to: Tile }[]): string | null {
  if (!Array.isArray(drops) || drops.length === 0) return "Choose at least one unit to unload"
  const used: Tile[] = []
  for (const drop of drops) {
    const cargo = cargoOf(transport).find((u) => u.id === drop.unit)
    if (!cargo) return "That unit is not in this transport"
    if (drops.filter((d) => d.unit === drop.unit).length > 1) return "A unit can be unloaded only once"
    const type = unitType(cargo)
    // The transport must stand on a tile its cargo could stand on, so a Landing Ship unloads only from a Shoal or Port.
    if (terrainAt(s, end).moveCost[type.moveType] === undefined) return `${type.name} cannot be unloaded from ${terrainAt(s, end).name}`
    if (!inBounds(s, drop.to) || distance(end, drop.to) !== 1) return "Units must be unloaded onto adjacent tiles"
    if (terrainAt(s, drop.to).moveCost[type.moveType] === undefined) return `${type.name} cannot enter ${terrainAt(s, drop.to).name}`
    // The transport's own starting tile is free once it has moved off it.
    const occupant = unitAt(s, drop.to)
    if (occupant && occupant.id !== transport.id) return "The drop tile is occupied"
    if (used.some((t) => sameTile(t, drop.to))) return "Each unit needs its own tile"
    used.push(drop.to)
  }
  return null
}

// ---- Applying commands ----

/** Validates and applies a command for the active seat, returning the new state and what happened. */
export function apply(state: GameState, command: Command, rolls: number[] = []): { state: GameState; events: GameEvent[] } {
  const reason = validate(state, state.activeSeat, command)
  if (reason) throw new Error(reason)
  const s = structuredClone(state)
  const events: GameEvent[] = []
  if (command.c === "endTurn") {
    endTurn(s, events)
  } else if (command.c === "resign") {
    eliminate(s, s.activeSeat, "resign", null, events)
    if (s.winner === null) endTurn(s, events)
  } else if (command.c === "build") {
    const type = rules.units[command.type]
    if (unitAt(s, command.at)) {
      // A hidden unit stands on the property: nothing is built and nothing is spent.
      events.push({ e: "buildBlocked", at: command.at })
    } else {
      s.players[s.activeSeat].funds! -= type.cost
      const unit = addUnit(s, command.type, s.activeSeat, command.at, false, s.settings.fog ? randomId(s, rolls[0]) : undefined)
      events.push({ e: "built", unit: unit.id, type: command.type, at: command.at, cost: type.cost })
    }
  } else {
    applyOrder(s, command.unit, command.path, command.action, rolls, events)
    checkRouts(s, events)
    if (s.winner === null && !s.players[s.activeSeat].alive) endTurn(s, events)
  }
  if (s.settings.fog) refreshKnown(state, s)
  return { state: s, events }
}

/** Each seat learns the owner of every property it sees now, and of every property it owned before the command. */
function refreshKnown(before: GameState, s: GameState) {
  s.players.forEach((_, seat) => {
    const sight = vision(s, seat)
    s.properties.forEach((p, i) => {
      if (p.known && (sight[p.row * s.width + p.col] >= 1 || before.properties[i].owner === seat)) p.known[seat] = p.owner
    })
  })
}

/** The id for a unit built under fog: the caller's random roll, moved past any id already in use. */
function randomId(s: GameState, roll: number | undefined): number {
  if (!Number.isInteger(roll) || roll! < 1 || roll! > MAX_UNIT_ID) throw new Error("A build under fog needs a random unit id")
  let id = roll!
  while (findUnit(s, id)) id = (id % MAX_UNIT_ID) + 1
  return id
}

/** Without `id`, the unit's id is its place in creation order. */
function addUnit(s: GameState, typeId: string, owner: number, at: Tile, ready: boolean, id?: number): Unit {
  const type = rules.units[typeId]
  const serial = s.nextUnitId!++
  const unit: Unit = {
    id: id ?? serial,
    type: typeId,
    owner,
    col: at.col,
    row: at.row,
    hp: MAX_HP,
    fuel: type.fuel,
    ammo: type.ammo,
    ready,
  }
  if (type.cargo) unit.cargo = []
  if (type.fuelPerDayHidden !== undefined) unit.submerged = false
  if (s.settings.fog) unit.serial = serial
  s.units.push(unit)
  s.players[owner].hadUnit = true
  return unit
}

/** Under fog, how the unit's id is drawn: the room or client passes a random id in (see `idRollsNeeded`). */
export const MAX_UNIT_ID = 2 ** 31 - 1

/** When a unit was created: `serial` under fog, where ids are random; the id itself without fog. */
function creationOrder(unit: Unit): number {
  return unit.serial ?? unit.id
}

/** Capture progress is lost when the capturing unit leaves or dies. */
function vacate(s: GameState, tile: Tile) {
  const property = propertyAt(s, tile)
  if (property) property.capture = CAPTURE_POINTS
}

function removeUnit(s: GameState, unit: Unit) {
  s.units = s.units.filter((u) => u !== unit)
  vacate(s, unit)
}

/** Removes a unit and its cargo, which is lost with it. */
function destroy(s: GameState, unit: Unit, events: GameEvent[], reason?: "fuel") {
  removeUnit(s, unit)
  events.push(reason ? { e: "destroyed", unit: unit.id, reason } : { e: "destroyed", unit: unit.id })
  for (const cargo of cargoOf(unit)) events.push({ e: "destroyed", unit: cargo.id, reason: "transport" })
}

function resupply(unit: Unit) {
  const type = unitType(unit)
  unit.fuel = type.fuel
  unit.ammo = type.ammo
}

function applyOrder(s: GameState, unitId: number, path: Tile[], action: Action, rolls: number[], events: GameEvent[]) {
  const unit = s.units.find((u) => u.id === unitId)!
  const type = unitType(unit)
  // Ambush: validation saw every enemy unit the seat can see, so an enemy on the path is a hidden one.
  // The unit stops on the tile before it, which is free: a friendly unit there would be next to the
  // enemy and so would see it. Its action is lost.
  const blocked = path.findIndex((t, i) => {
    const occupant = i > 0 ? unitAt(s, t) : undefined
    return occupant !== undefined && occupant.owner !== unit.owner
  })
  let ambusher: Unit | undefined
  if (blocked > 0) {
    ambusher = unitAt(s, path[blocked])!
    path = path.slice(0, blocked)
  }
  // Under fog a drone may be sent onto a property that changed hands out of its owner's sight. It stops
  // on the last tile of its path where it may stand and is free, at worst its own, and loses its action.
  const stopped = !mayStandOn(s, unit, path[path.length - 1])
  if (stopped) {
    while (path.length > 1 && !(mayStandOn(s, unit, path[path.length - 1]) && !unitAt(s, path[path.length - 1]))) path = path.slice(0, -1)
  }
  if (path.length > 1) {
    const cost = path.slice(1).reduce((sum, t) => sum + terrainAt(s, t).moveCost[type.moveType]!, 0)
    vacate(s, unit)
    const end = path[path.length - 1]
    for (const u of [unit, ...cargoOf(unit)]) {
      u.col = end.col
      u.row = end.row
    }
    unit.fuel -= cost
    events.push({ e: "moved", unit: unit.id, path })
  }
  unit.ready = false
  if (ambusher) {
    events.push({ e: "ambushed", unit: unit.id, by: ambusher.id })
    return
  }
  if (stopped) return

  if (action.a === "load") {
    const transport = s.units.find((u) => u !== unit && sameTile(u, unit))!
    s.units = s.units.filter((u) => u !== unit)
    ;(transport.cargo ??= []).push(unit)
    events.push({ e: "loaded", unit: unit.id, into: transport.id })
  } else if (action.a === "unload") {
    for (const drop of action.drops) {
      // Under fog a drop tile may hold a hidden enemy; that cargo stays aboard.
      if (unitAt(s, drop.to)) continue
      const cargo = unit.cargo!.find((c) => c.id === drop.unit)!
      unit.cargo = unit.cargo!.filter((c) => c !== cargo)
      cargo.col = drop.to.col
      cargo.row = drop.to.row
      cargo.ready = false
      s.units.push(cargo)
      events.push({ e: "unloaded", unit: cargo.id, from: unit.id, to: { col: drop.to.col, row: drop.to.row } })
    }
    s.units.sort((a, b) => creationOrder(a) - creationOrder(b))
  } else if (action.a === "supply") {
    const targets = supplyTargets(s, unit, unit)
    for (const target of targets) resupply(target)
    events.push({ e: "supplied", unit: unit.id, units: targets.map((u) => u.id) })
  } else if (action.a === "dive" || action.a === "surface") {
    unit.submerged = action.a === "dive"
    events.push({ e: "submerged", unit: unit.id, submerged: unit.submerged })
  } else if (action.a === "join") {
    const into = s.units.find((u) => u !== unit && sameTile(u, unit))!
    const hp = unit.hp + into.hp
    const refund = (Math.floor(Math.max(0, hp - MAX_HP) / 10) * type.cost) / 10
    into.hp = Math.min(MAX_HP, hp)
    into.fuel = Math.min(type.fuel, into.fuel + unit.fuel)
    if (into.ammo !== null && unit.ammo !== null) into.ammo = Math.min(type.ammo!, into.ammo + unit.ammo)
    into.ready = false
    s.units = s.units.filter((u) => u !== unit)
    s.players[unit.owner].funds! += refund
    events.push({ e: "joined", unit: unit.id, into: into.id, hp: into.hp, refund })
  } else if (action.a === "capture") {
    const property = propertyAt(s, unit)!
    property.capture -= shownHp(unit.hp)
    if (property.capture > 0) {
      events.push({ e: "captureProgress", at: { col: property.col, row: property.row }, points: property.capture })
    } else {
      const previous = property.owner
      property.owner = unit.owner
      property.capture = CAPTURE_POINTS
      events.push({ e: "captured", at: { col: property.col, row: property.row }, seat: unit.owner })
      if (property.type === "hq" && previous !== null) {
        becomeCity(s, property)
        property.known?.fill(unit.owner)
        eliminate(s, previous, "hq", unit.owner, events)
      }
    }
  } else if (action.a === "attack") {
    const target = unitAt(s, action.target)!
    const luck = (i: number) => (s.settings.luck ? (rolls[i] ?? 0) : 0)
    strike(s, unit, target, luck(0), false, events)
    if (type.oneWay) destroy(s, unit, events)
    else if (target.hp > 0 && firesBack(unit, target)) strike(s, target, unit, luck(1), true, events)
  }
}

function strike(s: GameState, attacker: Unit, defender: Unit, luck: number, counter: boolean, events: GameEvent[]) {
  const w = weapon(attacker.type, attacker.ammo, defender.type)
  if (!w) return
  const damage = damageOn(s, attacker, defender, luck)!
  if (w.primary && attacker.ammo !== null) attacker.ammo--
  defender.hp = Math.max(0, defender.hp - damage)
  events.push({ e: "attacked", attacker: attacker.id, defender: defender.id, damage, hp: defender.hp, counter })
  if (defender.hp === 0) destroy(s, defender, events)
}

function becomeCity(s: GameState, property: Property) {
  property.type = "city"
  s.tiles[property.row * s.width + property.col] = "city"
}

/**
 * Removes the seat's units and hands its properties to the capturer of its HQ, or makes them neutral.
 * A third seat's unit capturing one of those properties keeps its progress; the capturer's own unit on
 * one has nothing left to capture. An elimination is public, so under fog every seat learns where the
 * eliminated seat's properties went.
 */
function eliminate(s: GameState, seat: number, reason: EliminationReason, capturer: number | null, events: GameEvent[]) {
  s.players[seat].alive = false
  for (const unit of s.units.filter((u) => u.owner === seat)) removeUnit(s, unit)
  for (const property of s.properties) {
    if (property.owner !== seat) continue
    if (property.type === "hq") becomeCity(s, property)
    property.owner = capturer
    if (capturer !== null && unitAt(s, property)?.owner === capturer) property.capture = CAPTURE_POINTS
    property.known?.fill(capturer)
  }
  events.push(capturer === null ? { e: "eliminated", seat, reason } : { e: "eliminated", seat, reason, capturer })
  const alive = s.players.flatMap((p, i) => (p.alive ? [i] : []))
  if (alive.length === 1 && s.winner === null) {
    s.winner = alive[0]
    events.push({ e: "matchOver", winner: alive[0] })
  }
}

function checkRouts(s: GameState, events: GameEvent[]) {
  s.players.forEach((player, seat) => {
    if (player.alive && player.hadUnit && !s.units.some((u) => u.owner === seat)) eliminate(s, seat, "rout", null, events)
  })
}

function endTurn(s: GameState, events: GameEvent[]) {
  // Fuel upkeep can rout the next player at the start of their turn; their turn then passes too.
  do {
    let seat = s.activeSeat
    do {
      seat = (seat + 1) % s.players.length
      if (seat === 0) s.day++
    } while (!s.players[seat].alive)
    s.activeSeat = seat
    startTurn(s, events)
    checkRouts(s, events)
  } while (s.winner === null && !s.players[s.activeSeat].alive)
}

/** Income, resupply, repair, fuel upkeep, and ready, in that order, for the active seat. */
function startTurn(s: GameState, events: GameEvent[]) {
  const seat = s.activeSeat
  const player = s.players[seat]
  const income = s.settings.fundsPerProperty * s.properties.filter((p) => p.owner === seat).length
  player.funds! += income
  events.push({ e: "turnStarted", seat, day: s.day, income })

  const own = s.units.filter((u) => u.owner === seat)
  const trucks = own.filter((u) => SUPPLIERS.includes(u.type))
  const onProperty: Unit[] = []
  const resupplied: number[] = []
  for (const unit of own) {
    const property = propertyAt(s, unit)
    if (property?.owner === seat && SERVICES[property.type].includes(unitType(unit).class)) onProperty.push(unit)
    if (onProperty.includes(unit) || trucks.some((t) => distance(t, unit) === 1)) {
      resupply(unit)
      resupplied.push(unit.id)
    }
    if (CARGO_SUPPLIERS.includes(unit.type)) {
      for (const cargo of cargoOf(unit)) {
        resupply(cargo)
        resupplied.push(cargo.id)
      }
    }
  }
  if (resupplied.length > 0) events.push({ e: "resupplied", units: resupplied })
  for (const unit of onProperty) repair(s, unit, unitType(unit), events)

  // Cargo pays no upkeep, and neither does a unit its owned Airport or Port just serviced.
  for (const unit of own) {
    const type = unitType(unit)
    if (!UPKEEP_CLASSES.includes(type.class) || onProperty.includes(unit)) continue
    unit.fuel = Math.max(0, unit.fuel - (unit.submerged ? type.fuelPerDayHidden! : type.fuelPerDay))
    if (unit.fuel === 0) destroy(s, unit, events, "fuel")
  }
  for (const unit of s.units) if (unit.owner === seat) unit.ready = true
}

function repair(s: GameState, unit: Unit, type: UnitType, events: GameEvent[]) {
  const player = s.players[unit.owner]
  for (const amount of [20, 10]) {
    const hp = Math.min(MAX_HP, unit.hp + amount)
    const cost = ((shownHp(hp) - shownHp(unit.hp)) * type.cost) / 10
    if (hp === unit.hp || cost > player.funds!) continue
    player.funds! -= cost
    unit.hp = hp
    events.push({ e: "repaired", unit: unit.id, hp, cost })
    return
  }
}
