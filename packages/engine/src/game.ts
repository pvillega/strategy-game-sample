// Match state and the rules of docs/specs/02-game-rules.md for the milestone 1 land game.
// Pure functions over plain data: the caller passes luck rolls in.
import type { Action, Command, EliminationReason, GameEvent, Tile } from "@game/protocol"
import { distance, neighbours, sameTile } from "./hex"
import { validateMap, type MapFile } from "./map"
import {
  CAPTURE_POINTS,
  ENABLED_UNITS,
  MAX_HP,
  SERVICES,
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
}

export interface Property {
  col: number
  row: number
  type: PropertyType
  owner: number | null
  /** Capture points left; reduced only while a capturing unit stays on the property. */
  capture: number
}

export interface Player {
  funds: number
  alive: boolean
  /** Rout applies only once a player has had at least one unit. */
  hadUnit: boolean
}

export interface Settings {
  fundsPerProperty: number
  startingFunds: number
  luck: boolean
  unitCap: number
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
  nextUnitId: number
  winner: number | null
}

export const DEFAULT_SETTINGS: Settings = { fundsPerProperty: 1000, startingFunds: 0, luck: true, unitCap: 50 }

export function createGame(map: MapFile, settings: Partial<Settings> = {}): GameState {
  const errors = validateMap(map)
  if (errors.length > 0) throw new Error(`Invalid map "${map.name}": ${errors.join("; ")}`)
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
  for (const u of map.units) addUnit(s, u.type, u.owner, u, true)
  startTurn(s, [])
  return s
}

// ---- Queries ----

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

/** Whether the unit may end its move on the tile: empty, its own tile, or a friendly unit it can join. */
export function canEndOn(s: GameState, unit: Unit, tile: Tile): boolean {
  const occupant = unitAt(s, tile)
  return !occupant || occupant === unit || canJoin(unit, occupant)
}

function canJoin(unit: Unit, into: Unit): boolean {
  return into !== unit && into.owner === unit.owner && into.type === unit.type && shownHp(into.hp) < 10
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
 * Damage by the v1 formula: floor((base + luck) × attackerShownHP × (100 − stars × defenderShownHP) / 1000).
 * Returns null when the attacker has no usable weapon against the defender. `ammo` defaults to full.
 */
export function combatDamage(
  attacker: { type: string; hp: number; ammo?: number | null },
  defender: { type: string; hp: number },
  defenderTerrain: string,
  luck: number,
): number | null {
  const ammo = attacker.ammo === undefined ? rules.units[attacker.type].ammo : attacker.ammo
  const w = weapon(attacker.type, ammo, defender.type)
  if (!w) return null
  const defenderClass = rules.units[defender.type].class
  const stars = defenderClass === "heli" || defenderClass === "plane" ? 0 : rules.terrain[defenderTerrain].defense
  const damage = Math.floor(((w.base + luck) * shownHp(attacker.hp) * (100 - stars * shownHp(defender.hp))) / 1000)
  return Math.max(0, damage)
}

function damageOn(s: GameState, attacker: Unit, defender: Unit, luck: number): number | null {
  return combatDamage(attacker, defender, s.tiles[defender.row * s.width + defender.col], luck)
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
    return d >= min && d <= max && weapon(unit.type, unit.ammo, target.type) !== null
  })
}

export interface DamagePreview {
  min: number
  max: number
  /** Counterattack damage range, or null when the defender cannot or may not fire back. */
  counter: { min: number; max: number } | null
}

/** Damage range for an attack from `from`, over every luck roll (or luck 0 with luck off). */
export function damagePreview(s: GameState, attacker: Unit, from: Tile, defender: Unit): DamagePreview | null {
  const maxLuck = s.settings.luck ? 9 : 0
  const moved = { ...attacker, col: from.col, row: from.row }
  const min = damageOn(s, moved, defender, 0)
  const max = damageOn(s, moved, defender, maxLuck)
  if (min === null || max === null) return null
  let counter: DamagePreview["counter"] = null
  if (distance(from, defender) === 1 && isDirect(unitType(defender)) && defender.hp - min > 0) {
    const at = (hp: number, luck: number) => combatDamage({ ...defender, hp }, moved, s.tiles[from.row * s.width + from.col], luck)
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

// ---- Validation ----

/** Returns why the command is not allowed, or null when it is. */
export function validate(s: GameState, seat: number, command: Command): string | null {
  if (s.winner !== null) return "The match is over"
  if (seat !== s.activeSeat) return "It is not your turn"
  switch (command.c) {
    case "endTurn":
      return null
    case "build":
      return validateBuild(s, seat, command.at, command.type)
    case "order":
      return validateOrder(s, seat, command.unit, command.path, command.action)
    default:
      return "Unknown command"
  }
}

function validateBuild(s: GameState, seat: number, at: Tile, typeId: string): string | null {
  const property = propertyAt(s, at)
  if (!property || property.owner !== seat) return "You do not own a property there"
  const type = rules.units[typeId]
  if (!type || !ENABLED_UNITS.includes(typeId)) return `Unit type ${typeId} is not available`
  if (type.builtAt !== property.type) return `${type.name} cannot be built at a ${property.type}`
  if (unitAt(s, at)) return "The property is occupied"
  if (s.players[seat].funds < type.cost) return "Not enough funds"
  if (s.units.filter((u) => u.owner === seat).length >= s.settings.unitCap) return "Unit cap reached"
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
  if (occupant && occupant !== unit) return "The destination is occupied"
  switch (action.a) {
    case "wait":
      return null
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

// ---- Applying commands ----

/** Validates and applies a command for the active seat, returning the new state and what happened. */
export function apply(state: GameState, command: Command, rolls: number[] = []): { state: GameState; events: GameEvent[] } {
  const reason = validate(state, state.activeSeat, command)
  if (reason) throw new Error(reason)
  const s = structuredClone(state)
  const events: GameEvent[] = []
  if (command.c === "endTurn") {
    endTurn(s, events)
  } else if (command.c === "build") {
    const type = rules.units[command.type]
    s.players[s.activeSeat].funds -= type.cost
    const unit = addUnit(s, command.type, s.activeSeat, command.at, false)
    events.push({ e: "built", unit: unit.id, type: command.type, at: command.at, cost: type.cost })
  } else {
    applyOrder(s, command.unit, command.path, command.action, rolls, events)
    checkRouts(s, events)
    if (s.winner === null && !s.players[s.activeSeat].alive) endTurn(s, events)
  }
  return { state: s, events }
}

function addUnit(s: GameState, typeId: string, owner: number, at: Tile, ready: boolean): Unit {
  const type = rules.units[typeId]
  const unit: Unit = {
    id: s.nextUnitId++,
    type: typeId,
    owner,
    col: at.col,
    row: at.row,
    hp: MAX_HP,
    fuel: type.fuel,
    ammo: type.ammo,
    ready,
  }
  s.units.push(unit)
  s.players[owner].hadUnit = true
  return unit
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

function applyOrder(s: GameState, unitId: number, path: Tile[], action: Action, rolls: number[], events: GameEvent[]) {
  const unit = s.units.find((u) => u.id === unitId)!
  const type = unitType(unit)
  if (path.length > 1) {
    const cost = path.slice(1).reduce((sum, t) => sum + terrainAt(s, t).moveCost[type.moveType]!, 0)
    vacate(s, unit)
    const end = path[path.length - 1]
    unit.col = end.col
    unit.row = end.row
    unit.fuel -= cost
    events.push({ e: "moved", unit: unit.id, path })
  }
  unit.ready = false

  if (action.a === "join") {
    const into = s.units.find((u) => u !== unit && sameTile(u, unit))!
    const hp = unit.hp + into.hp
    const refund = (Math.floor(Math.max(0, hp - MAX_HP) / 10) * type.cost) / 10
    into.hp = Math.min(MAX_HP, hp)
    into.fuel = Math.min(type.fuel, into.fuel + unit.fuel)
    if (into.ammo !== null && unit.ammo !== null) into.ammo = Math.min(type.ammo!, into.ammo + unit.ammo)
    into.ready = false
    s.units = s.units.filter((u) => u !== unit)
    s.players[unit.owner].funds += refund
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
        eliminate(s, previous, "hq", unit.owner, events)
      }
    }
  } else if (action.a === "attack") {
    const target = unitAt(s, action.target)!
    const luck = (i: number) => (s.settings.luck ? (rolls[i] ?? 0) : 0)
    strike(s, unit, target, luck(0), false, events)
    if (target.hp > 0 && distance(unit, target) === 1 && isDirect(unitType(target))) {
      strike(s, target, unit, luck(1), true, events)
    }
  }
}

function strike(s: GameState, attacker: Unit, defender: Unit, luck: number, counter: boolean, events: GameEvent[]) {
  const w = weapon(attacker.type, attacker.ammo, defender.type)
  if (!w) return
  const damage = damageOn(s, attacker, defender, luck)!
  if (w.primary && attacker.ammo !== null) attacker.ammo--
  defender.hp = Math.max(0, defender.hp - damage)
  events.push({ e: "attacked", attacker: attacker.id, defender: defender.id, damage, hp: defender.hp, counter })
  if (defender.hp === 0) {
    removeUnit(s, defender)
    events.push({ e: "destroyed", unit: defender.id })
  }
}

function becomeCity(s: GameState, property: Property) {
  property.type = "city"
  s.tiles[property.row * s.width + property.col] = "city"
}

function eliminate(s: GameState, seat: number, reason: EliminationReason, capturer: number | null, events: GameEvent[]) {
  s.players[seat].alive = false
  for (const unit of s.units.filter((u) => u.owner === seat)) removeUnit(s, unit)
  for (const property of s.properties) {
    if (property.owner !== seat) continue
    if (property.type === "hq") becomeCity(s, property)
    property.owner = capturer
    if (capturer !== null) property.capture = CAPTURE_POINTS
  }
  events.push({ e: "eliminated", seat, reason })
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
  let seat = s.activeSeat
  do {
    seat = (seat + 1) % s.players.length
    if (seat === 0) s.day++
  } while (!s.players[seat].alive)
  s.activeSeat = seat
  startTurn(s, events)
}

/** Income, resupply, repair, and ready, in that order, for the active seat. */
function startTurn(s: GameState, events: GameEvent[]) {
  const seat = s.activeSeat
  const player = s.players[seat]
  const income = s.settings.fundsPerProperty * s.properties.filter((p) => p.owner === seat).length
  player.funds += income
  events.push({ e: "turnStarted", seat, day: s.day, income })
  for (const unit of s.units) {
    if (unit.owner !== seat) continue
    const type = unitType(unit)
    const property = propertyAt(s, unit)
    if (property?.owner === seat && SERVICES[property.type].includes(type.class)) {
      unit.fuel = type.fuel
      unit.ammo = type.ammo
      repair(s, unit, type, events)
    }
    unit.ready = true
  }
}

function repair(s: GameState, unit: Unit, type: UnitType, events: GameEvent[]) {
  const player = s.players[unit.owner]
  for (const amount of [20, 10]) {
    const hp = Math.min(MAX_HP, unit.hp + amount)
    const cost = ((shownHp(hp) - shownHp(unit.hp)) * type.cost) / 10
    if (hp === unit.hp || cost > player.funds) continue
    player.funds -= cost
    unit.hp = hp
    events.push({ e: "repaired", unit: unit.id, hp, cost })
    return
  }
}
