// The Canvas client. Two modes share the drawing and input code:
// - Hot-seat, at `/`: two players share one browser tab; this file applies commands with the engine
//   and rolls luck.
// - Online (milestone 2), at `/m/<matchId>#<seatToken>`: commands go to the server's MatchRoom, which
//   validates them, rolls luck, and sends back events and the new view; this file renders from those.
// - Replay (milestone 6), at `/r/<matchId>` or from the game-over screen: steps through a finished
//   match's command log with the engine, as everyone or as one seat saw it.
// - Map editor (milestone 6), at `/editor`: paints a map, validates it with the engine, and exports it
//   in the format of the files in maps/.
// In both, the engine owns every rule; here it only lists move ranges, targets, and damage previews.
// `state` is always what the viewing seat may see: the server's view online, and in hot-seat the
// engine's view of the full game for the active seat. Under fog, hot-seat hides the map between turns.
import type { Action, ClientMessage, Command, CreateMatchResponse, GameEvent, LogEntry, MatchInfo, ReplayResponse, ServerMessage, Tile } from "@game/protocol"
import {
  CAPTURE_POINTS,
  DEFAULT_SETTINGS,
  ENABLED_UNITS,
  MAX_HP,
  MAX_UNIT_ID,
  PROPERTY_TYPES,
  apply,
  attackTargets,
  buildableUnits,
  canEndOn,
  cargoOf,
  createGame,
  damagePreview,
  distance,
  eventsFor,
  findUnit,
  formatMap,
  inBounds,
  jammed,
  neighbours,
  idRollsNeeded,
  luckRollsNeeded,
  mapStats,
  pathTo,
  pixelToTile,
  playerView,
  propertyAt,
  reachable,
  rules,
  sameTile,
  shownHp,
  terrainAt,
  tileToPixel,
  tileVisible,
  unitAt,
  unitType,
  unitVisible,
  validate,
  validateMap,
  vision,
  type GameState,
  type MapFile,
  type PropertyType,
  type Reach,
  type Unit,
} from "@game/engine"
import { drawUnitIcon, loadIcons, orderIcon, unitIcon, type OrderIcon } from "./icons"
import coralStrait from "../../../maps/coral-strait.json"
import twinRivers from "../../../maps/twin-rivers.json"
import triValley from "../../../maps/tri-valley.json"
import fourCorners from "../../../maps/four-corners.json"

const MAPS = [coralStrait, twinRivers, triValley, fourCorners] as MapFile[]
/** Where the map editor keeps the map being edited; hot-seat offers it when it is valid. */
const EDITOR_KEY = "editor:map"
/** The maps the hot-seat page offers: the built-in ones, then the editor's map when it is valid. */
let hotMaps = MAPS

const SEAT_NAMES = ["Red", "Blue", "Green", "Yellow"]
const SEAT_COLORS = ["#d9534f", "#4a7fd9", "#4caf50", "#e0b020"]
const TERRAIN_COLORS: Record<string, string> = {
  plains: "#8fbf5a",
  road: "#cbbd8f",
  woods: "#4f8a42",
  mountain: "#9a8a72",
  river: "#4a90c8",
  bridge: "#cbbd8f",
  shoal: "#e3d28f",
  sea: "#2f6aa8",
  reef: "#3d7f9e",
}
const PROPERTY_GREY = "#b9b4a6"

type Mode =
  | { k: "idle" }
  /** Showing the move range of a unit that cannot take orders now. */
  | { k: "inspect"; unit: Unit; reach: Map<number, Reach> }
  /** Choosing where to move; `items` are the orders the unit can take without moving. */
  | { k: "selected"; unit: Unit; reach: Map<number, Reach>; items: MenuItem[] }
  /** Choosing an order at the end of `path`, or the cargo to unload there. */
  | { k: "actions"; unit: Unit; path: Tile[]; prompt: string; items: MenuItem[] }
  | { k: "target"; unit: Unit; path: Tile[]; targets: Unit[] }
  /** Choosing where to drop `cargo`; `drops` are the drops already chosen for this Unload. */
  | { k: "drop"; unit: Unit; path: Tile[]; drops: Drop[]; cargo: Unit; tiles: Tile[] }
  | { k: "build"; at: Tile; items: MenuItem[] }

interface MenuItem {
  label: string
  detail?: string
  /** One line for the Orders panel on what the choice does. */
  hint?: string
  icon: OrderIcon
  /** A unit type whose icon stands in for `icon`: the unit to build or to drop. */
  unit?: string
  disabled?: boolean
  run: () => void
}

type Drop = { unit: number; to: Tile }

/** Hot-seat only: the whole game, which `state` shows through the active seat's eyes. */
let full: GameState = createGame(MAPS[0])
let state: GameState = full
/** Hot-seat: the match as created and every command applied since, with its rolls, for the replay. */
let hotStart: GameState = full
let hotLog: LogEntry[] = []
/** Hot-seat under fog: each seat's own log lines, as the server would send them online. */
let seatLogs: string[][] = []
/** Hot-seat under fog: the map is hidden until the player whose turn it is clicks to show it. */
let handover = false
let mode: Mode = { k: "idle" }
/** Whether the choices of `mode` also show in the menu on the map: yes when the player opened them on the map (a destination click or a right-click), no when they came from the Orders panel. */
let menuOnMap = false
let hover: Tile | null = null

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const canvas = $<HTMLCanvasElement>("#map")
const ctx = canvas.getContext("2d")!
const main = $("main")
const menu = $("#menu")
const tooltip = $("#tooltip")
const banner = $("#banner")
const logList = $("#log")
const endTurnButton = $<HTMLButtonElement>("#end-turn")
const mapChoice = $<HTMLSelectElement>("#map-choice")
const resignButton = $<HTMLButtonElement>("#resign")
const fogChoice = $<HTMLInputElement>("#fog-choice")
const unitSetChoice = $<HTMLSelectElement>("#unit-set-choice")
const doctrineChoice = $("#doctrine-choice")
const handoverPanel = $("#handover")

// ---- Geometry ----

// The map is drawn in map units, where a hex has circumradius SIZE, and the canvas shows it `scale`
// times larger so that it fills the room the page has for it.
const SIZE = 28
const PAD = 12
const HEX_W = Math.sqrt(3) * SIZE
const X0 = PAD + HEX_W / 2
const Y0 = PAD + SIZE
const MIN_SCALE = 0.7
const MAX_SCALE = 1.8
let mapWidth = 0
let mapHeight = 0
let scale = 0
let canvasKey = ""

/** The largest scale at which the map fits beside the panels and above the bottom of the window. */
function fitScale(): number {
  const layout = getComputedStyle(main)
  const px = (value: string) => parseFloat(value) || 0
  // The first grid column holds the map; the others are the panels beside it, if the window has room for any.
  const columns = layout.gridTemplateColumns.split(" ").map(px)
  const beside = columns.slice(1).reduce((sum, w) => sum + w, 0) + px(layout.columnGap) * (columns.length - 1)
  const roomX = main.clientWidth - px(layout.paddingLeft) - px(layout.paddingRight) - beside
  const roomY = window.innerHeight - (main.getBoundingClientRect().top + window.scrollY) - px(layout.paddingTop) - px(layout.paddingBottom)
  // With the panels below the map the page scrolls anyway, so only the width limits the map.
  const fit = columns.length > 1 ? Math.min(roomX / mapWidth, roomY / mapHeight) : roomX / mapWidth
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, fit))
}

/** Fits the canvas to the current map and window; online, the map is known only once the server's view arrives. */
function sizeCanvas(refit = false) {
  const width = Math.ceil(PAD * 2 + HEX_W * (state.width + 0.5))
  const height = Math.ceil(PAD * 2 + SIZE * 2 + SIZE * 1.5 * (state.height - 1))
  if (refit || width !== mapWidth || height !== mapHeight) {
    mapWidth = width
    mapHeight = height
    scale = fitScale()
  }
  const dpr = window.devicePixelRatio || 1
  const key = `${mapWidth}x${mapHeight}@${scale}@${dpr}`
  if (key === canvasKey) return
  canvasKey = key
  canvas.width = Math.round(mapWidth * scale * dpr)
  canvas.height = Math.round(mapHeight * scale * dpr)
  canvas.style.width = `${mapWidth * scale}px`
  canvas.style.height = `${mapHeight * scale}px`
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0)
}

/**
 * The seat whose eyes the map shows: this tab's seat online, the active player in hot-seat, the chosen
 * seat in a replay. Null shows everything: a replay watched as everyone, and the map editor.
 */
function viewer(): number | null {
  if (replay) return replay.seat
  if (editing) return null
  return online?.seat ?? state.activeSeat
}

/** Whether the viewer sees a unit: enemy submerged Submarines are hidden unless adjacent to one of theirs. */
function sees(unit: Unit): boolean {
  const seat = viewer()
  return seat === null || unitVisible(state, seat, unit)
}

/** The unit on a tile as the viewer sees it. */
function visibleUnitAt(t: Tile): Unit | undefined {
  const unit = unitAt(state, t)
  return unit && sees(unit) ? unit : undefined
}

const key = (t: Tile) => t.row * state.width + t.col

/** Centre of a tile in map units. */
function centre(t: Tile) {
  const p = tileToPixel(t, SIZE)
  return { x: p.x + X0, y: p.y + Y0 }
}

function tileFromEvent(ev: MouseEvent): Tile | null {
  const r = canvas.getBoundingClientRect()
  const t = pixelToTile((ev.clientX - r.left) / scale - X0, (ev.clientY - r.top) / scale - Y0, SIZE)
  return inBounds(state, t) ? t : null
}

function allTiles(): Tile[] {
  const tiles: Tile[] = []
  for (let row = 0; row < state.height; row++) for (let col = 0; col < state.width; col++) tiles.push({ col, row })
  return tiles
}

// ---- Drawing ----

function hexPath(t: Tile, inset = 0) {
  const { x, y } = centre(t)
  const r = SIZE - inset
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 90)
    const px = x + r * Math.cos(a)
    const py = y + r * Math.sin(a)
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
}

function fillHex(t: Tile, color: string, inset = 0) {
  hexPath(t, inset)
  ctx.fillStyle = color
  ctx.fill()
}

function triangle(x: number, y: number, w: number, h: number, color: string) {
  ctx.beginPath()
  ctx.moveTo(x, y - h / 2)
  ctx.lineTo(x + w / 2, y + h / 2)
  ctx.lineTo(x - w / 2, y + h / 2)
  ctx.closePath()
  ctx.fillStyle = color
  ctx.fill()
}

function drawTerrain(t: Tile) {
  const id = state.tiles[key(t)]
  const property = propertyAt(state, t)
  fillHex(t, TERRAIN_COLORS[id] ?? PROPERTY_GREY)
  const { x, y } = centre(t)
  if (id === "woods") {
    triangle(x - 8, y + 2, 11, 14, "#2f5f2a")
    triangle(x + 7, y - 1, 11, 14, "#2f5f2a")
    triangle(x, y - 7, 10, 12, "#2f5f2a")
  } else if (id === "mountain") {
    triangle(x, y, 30, 24, "#6f604c")
    triangle(x, y - 7, 10, 9, "#eee")
  } else if (id === "bridge") {
    ctx.fillStyle = "#7a6a50"
    ctx.fillRect(x - SIZE * 0.8, y - 9, SIZE * 1.6, 3)
    ctx.fillRect(x - SIZE * 0.8, y + 6, SIZE * 1.6, 3)
  }
  if (property) {
    const color = property.owner === null ? "#ddd" : SEAT_COLORS[property.owner]
    if (property.owner !== null) {
      ctx.globalAlpha = 0.45
      fillHex(t, color, 2)
      ctx.globalAlpha = 1
    }
    ctx.fillStyle = color
    ctx.strokeStyle = "#222"
    ctx.lineWidth = 1.5
    ctx.beginPath()
    if (property.type === "factory") {
      ctx.rect(x - 10, y - 8, 20, 12)
      ctx.rect(x + 4, y - 16, 4, 8)
    } else if (property.type === "hq") {
      ctx.rect(x - 7, y - 10, 14, 16)
      ctx.rect(x - 1, y - 20, 2, 10)
      ctx.rect(x + 1, y - 20, 8, 5)
    } else if (property.type === "airport") {
      ctx.rect(x - 11, y - 2, 22, 8)
      ctx.rect(x - 3, y - 14, 6, 12)
      ctx.moveTo(x - 9, y - 9)
      ctx.lineTo(x + 9, y - 9)
    } else if (property.type === "port") {
      ctx.moveTo(x - 11, y - 2)
      ctx.lineTo(x + 11, y - 2)
      ctx.lineTo(x + 7, y + 6)
      ctx.lineTo(x - 7, y + 6)
      ctx.closePath()
      ctx.rect(x - 2, y - 14, 4, 12)
    } else {
      ctx.moveTo(x - 8, y - 4)
      ctx.lineTo(x, y - 12)
      ctx.lineTo(x + 8, y - 4)
      ctx.lineTo(x + 8, y + 5)
      ctx.lineTo(x - 8, y + 5)
      ctx.closePath()
    }
    ctx.fill()
    ctx.stroke()
  }
  hexPath(t)
  ctx.strokeStyle = "rgb(0 0 0 / 25%)"
  ctx.lineWidth = 1
  ctx.stroke()
}

/** Draws a unit with its cell centred on (x, y). Odd seats face left unless told otherwise, so two armies face each other. */
function drawUnit(unit: Unit, x: number, y: number, faceLeft = unit.owner % 2 === 1) {
  ctx.save()
  if (unit.submerged) ctx.globalAlpha *= 0.55
  drawUnitIcon(ctx, unit.type, unit.owner, x, y, { faceLeft, done: !unit.ready && unit.owner === state.activeSeat })
  ctx.restore()
  ctx.font = "bold 11px system-ui"
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  const badge = (text: string, left: number, top: number, background: string, color: string) => {
    ctx.fillStyle = background
    ctx.fillRect(left, top, 13, 13)
    ctx.fillStyle = color
    ctx.fillText(text, left + 6.5, top + 7)
  }
  // Bottom-right: HP when damaged. Top-left: cargo count on transports. Bottom-left: low fuel (F) or ammo (A), as in the source games.
  const hp = shownHp(unit.hp)
  if (hp < 10) badge(String(hp), x + 8, y + 7, "#111", "#fff")
  const cargo = cargoOf(unit).length
  if (cargo > 0) badge(String(cargo), x - 21, y - 20, "#f0e6c0", "#111")
  const type = unitType(unit)
  const lowFuel = unit.fuel <= Math.max(type.fuel / 5, type.fuelPerDay * 2)
  const lowAmmo = unit.ammo !== null && type.ammo !== null && unit.ammo <= Math.floor(type.ammo / 3)
  if (lowFuel || lowAmmo) badge(lowFuel ? "F" : "A", x - 21, y + 7, "#e0b020", "#111")
  ctx.textBaseline = "alphabetic"
}

/** The capture points left on properties being captured, at the top right of their tile, clear of the capturing unit. */
function drawCaptures() {
  ctx.font = "bold 12px system-ui"
  ctx.textAlign = "center"
  ctx.strokeStyle = "#000"
  ctx.lineWidth = 3
  ctx.fillStyle = "#fff"
  for (const property of state.properties) {
    if (property.capture === 20) continue
    const { x, y } = centre(property)
    ctx.strokeText(String(property.capture), x + 13, y - 11)
    ctx.fillText(String(property.capture), x + 13, y - 11)
  }
}

function drawPath(path: Tile[]) {
  if (path.length < 2) return
  ctx.beginPath()
  path.forEach((t, i) => {
    const { x, y } = centre(t)
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  })
  ctx.strokeStyle = "rgb(255 255 255 / 85%)"
  ctx.lineWidth = 6
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  ctx.stroke()
}

function draw() {
  const now = performance.now()
  if (playback) advancePlayback(now)
  sizeCanvas()
  ctx.clearRect(0, 0, mapWidth, mapHeight)
  for (const t of allTiles()) drawTerrain(t)
  const seat = viewer()
  if (state.settings.fog && seat !== null) {
    // Fogged tiles: outside the viewer's vision, or Woods and Reef none of its units is next to.
    const sight = vision(state, seat)
    for (const t of allTiles()) if (!tileVisible(state, sight, t)) fillHex(t, "rgb(10 14 22 / 58%)")
  }

  if (mode.k === "selected" || mode.k === "inspect") {
    const { unit, reach } = mode
    const tint = mode.k === "selected" ? "rgb(255 255 255 / 35%)" : "rgb(255 230 120 / 35%)"
    for (const t of allTiles()) {
      if (reach.has(key(t)) && canEndOn(state, unit, t)) fillHex(t, tint, 1)
    }
    const range = unitType(unit).range
    if (range && range[0] > 1) {
      for (const t of allTiles()) {
        const d = distance(unit, t)
        if (d >= range[0] && d <= range[1]) fillHex(t, "rgb(230 50 50 / 22%)", 1)
      }
    }
    if (mode.k === "selected" && hover && reach.has(key(hover))) drawPath(pathTo(state, reach, hover)!)
  } else if (mode.k === "actions" || mode.k === "target" || mode.k === "drop") {
    drawPath(mode.path)
    if (mode.k === "target") for (const t of mode.targets) fillHex(t, "rgb(230 50 50 / 50%)", 1)
    if (mode.k === "drop") for (const t of mode.tiles) fillHex(t, "rgb(120 220 255 / 45%)", 1)
  } else if (mode.k === "build") {
    fillHex(mode.at, "rgb(255 255 255 / 35%)", 1)
  }

  // The unit taking orders hops in place, two frames like a sprite sheet would give it.
  const hop = MOTION && Math.floor(now / HOP_MS) % 2 === 0 ? -3 : 0
  const moving = mode.k === "actions" || mode.k === "target" || mode.k === "drop" ? mode : null
  if (playback) {
    drawPlayback(playback, now)
  } else {
    for (const unit of state.units) {
      if (moving && unit.id === moving.unit.id) continue
      if (!sees(unit)) continue
      const { x, y } = centre(unit)
      drawUnit(unit, x, y + (mode.k === "selected" && unit.id === mode.unit.id ? hop : 0))
    }
  }
  if (moving) {
    // The unit stands at the end of its planned move, once it has walked there.
    const walked = walk?.path === moving.path ? (now - walk.start) / STEP_MS : Infinity
    const at = along(moving.path, walked, moving.unit.owner % 2 === 1)
    drawUnit(moving.unit, at.x, at.y + hop, at.faceLeft)
  }
  if (mode.k === "drop") {
    ctx.globalAlpha = 0.6
    for (const d of mode.drops) {
      const { x, y } = centre(d.to)
      drawUnit(findUnit(state, d.unit)!, x, y)
    }
    ctx.globalAlpha = 1
  }
  drawCaptures()
  drawPops(now)

  if (hover) {
    hexPath(hover, 1)
    ctx.strokeStyle = "#fff"
    ctx.lineWidth = 2
    ctx.stroke()
  }
  scheduleFrame(now)
}

// ---- Motion ----
// The sprites have one frame each, so they move as a whole: the unit taking orders hops, a unit walks
// its path tile by tile, an attacker lunges at its target, and a unit that is hit or destroyed blinks.

const MOTION = !matchMedia("(prefers-reduced-motion: reduce)").matches
const HOP_MS = 400
/** Time to walk one tile. */
const STEP_MS = 90
const HIT_MS = 380
const DIE_MS = 360
const POP_MS = 800

/** The planned move being walked: the selected unit goes to the tile the player clicked before the order is given. */
let walk: { path: Tile[]; start: number } | null = null

type Step =
  | { k: "move"; unit: Unit; path: Tile[]; ms: number }
  /** The attacker lunges, unless the fog hides it (null); halfway through, the hit lands and the defender shows `hp`. */
  | { k: "hit"; attacker: Unit | null; defender: Unit; hp: number; landed: boolean; ms: number }
  | { k: "die"; unit: Unit; ms: number }

/** Events being played back: the map shows `units`, which start as they were before the events and change step by step. */
interface Playback {
  units: Unit[]
  steps: Step[]
  /** When the first of `steps` began. */
  start: number
}
let playback: Playback | null = null

/** HP lost in a hit, rising from the top right of the unit that lost it. */
let pops: { text: string; x: number; y: number; start: number }[] = []

/**
 * Where a unit is after walking `tiles` tiles of `path`, and which way it faces: toward the end of the path,
 * since facing each step would turn it around on every row a straight path crosses.
 */
function along(path: Tile[], tiles: number, faceLeft: boolean) {
  const from = centre(path[0])
  const to = centre(path[path.length - 1])
  if (to.x !== from.x) faceLeft = to.x < from.x
  if (path.length < 2 || tiles <= 0) return { ...from, faceLeft }
  const i = Math.min(Math.floor(tiles), path.length - 2)
  const t = Math.min(1, tiles - i)
  const a = centre(path[i])
  const b = centre(path[i + 1])
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, faceLeft }
}

/**
 * Starts playing back the moves, attacks, and losses among `events`, which turned `before` into `state`.
 * `planned` says the player gave the order in this tab, so the unit has already walked its path.
 */
function play(events: GameEvent[], before: GameState, planned: boolean) {
  playback = null
  if (!MOTION) return
  const seat = viewer()
  const units = before.units.filter((u) => seat === null || unitVisible(before, seat, u)).map((u) => ({ ...u }))
  const shown = (id: number) => units.find((u) => u.id === id)
  const steps: Step[] = []
  for (const e of events) {
    if (e.e === "moved") {
      let unit = shown(e.unit)
      // Under fog the path holds only the tiles where the viewer saw the unit, so it may start at the edge of the fog.
      const after = state.units.find((u) => u.id === e.unit)
      if (!unit && after) units.push((unit = { ...after, col: e.path[0].col, row: e.path[0].row }))
      if (unit && e.path.length > 1) steps.push({ k: "move", unit, path: e.path, ms: planned ? 0 : (e.path.length - 1) * STEP_MS })
    } else if (e.e === "attacked") {
      const attacker = e.attacker === null ? null : shown(e.attacker)
      const defender = shown(e.defender)
      if (attacker !== undefined && defender) steps.push({ k: "hit", attacker, defender, hp: e.hp, landed: false, ms: HIT_MS })
    } else if (e.e === "destroyed") {
      const unit = shown(e.unit)
      if (unit) steps.push({ k: "die", unit, ms: DIE_MS })
    }
  }
  if (steps.some((step) => step.ms > 0)) playback = { units, steps, start: performance.now() }
}

function land(step: Step & { k: "hit" }, now: number) {
  const lost = shownHp(step.defender.hp) - shownHp(step.hp)
  step.defender.hp = step.hp
  step.landed = true
  const { x, y } = centre(step.defender)
  if (lost > 0) pops.push({ text: `−${lost}`, x: x + 14, y: y - 8, start: now })
}

/** Moves the playback on to the step in progress at `now`, and ends it after the last one. */
function advancePlayback(now: number) {
  const p = playback!
  while (p.steps.length > 0 && now - p.start >= p.steps[0].ms) {
    const step = p.steps.shift()!
    p.start += step.ms
    if (step.k === "move") {
      Object.assign(step.unit, step.path[step.path.length - 1])
      // A unit that boarded a transport, joined another, or went into the fog leaves the map where its path ends.
      const stays = state.units.some((u) => u.id === step.unit.id) || p.steps.some((later) => (later.k === "hit" ? later.attacker === step.unit || later.defender === step.unit : later.unit === step.unit))
      if (!stays) p.units = p.units.filter((u) => u !== step.unit)
    }
    else if (step.k === "hit" && !step.landed) land(step, now)
    else if (step.k === "die") p.units = p.units.filter((u) => u !== step.unit)
  }
  const step = p.steps[0]
  if (!step) playback = null
  else if (step.k === "hit" && !step.landed && now - p.start >= step.ms / 2) land(step, now)
}

function drawPlayback(p: Playback, now: number) {
  const step = p.steps[0]
  const t = step.ms > 0 ? (now - p.start) / step.ms : 0
  const blink = Math.floor(now / 60) % 2 === 0
  for (const unit of p.units) {
    let { x, y } = centre(unit)
    let faceLeft = unit.owner % 2 === 1
    if (step.k === "move" && unit === step.unit) {
      ;({ x, y, faceLeft } = along(step.path, t * (step.path.length - 1), faceLeft))
    } else if (step.k === "hit" && unit === step.attacker) {
      // A lunge at a neighbour; a recoil from a shot at range.
      const to = centre(step.defender)
      const far = Math.hypot(to.x - x, to.y - y)
      const reach = Math.sin(Math.PI * t) * (far > HEX_W * 1.5 ? -4 : 12)
      faceLeft = to.x === x ? faceLeft : to.x < x
      x += ((to.x - x) / far) * reach
      y += ((to.y - y) / far) * reach
    } else if (blink && ((step.k === "hit" && unit === step.defender && step.landed) || (step.k === "die" && unit === step.unit))) {
      continue
    }
    drawUnit(unit, x, y, faceLeft)
  }
}

function drawPops(now: number) {
  pops = pops.filter((pop) => now - pop.start < POP_MS)
  ctx.font = "bold 15px system-ui"
  ctx.textAlign = "center"
  ctx.lineWidth = 3
  ctx.strokeStyle = "#111"
  ctx.fillStyle = "#ffd75e"
  for (const pop of pops) {
    const age = (now - pop.start) / POP_MS
    ctx.globalAlpha = 1 - age ** 3
    ctx.strokeText(pop.text, pop.x, pop.y - age * 10)
    ctx.fillText(pop.text, pop.x, pop.y - age * 10)
  }
  ctx.globalAlpha = 1
}

let cancelFrame = () => {}

/** Draws again when the map has motion to show: every frame during a walk or a playback, at each hop while a unit takes orders. */
function scheduleFrame(now: number) {
  cancelFrame()
  cancelFrame = () => {}
  const planning = mode.k === "selected" || mode.k === "actions" || mode.k === "target" || mode.k === "drop"
  const walking = planning && walk !== null && now - walk.start < (walk.path.length - 1) * STEP_MS
  if (playback || pops.length > 0 || walking) {
    const id = requestAnimationFrame(draw)
    cancelFrame = () => cancelAnimationFrame(id)
  } else if (MOTION && planning) {
    const id = setTimeout(draw, HOP_MS - (now % HOP_MS))
    cancelFrame = () => clearTimeout(id)
  }
}

// ---- Panels ----

const money = (n: number) => n.toLocaleString("en-US")
const dot = (seat: number) => `<span class="seat" style="background:${SEAT_COLORS[seat]}"></span>`

function renderHeader() {
  if (online && online.seat === null) {
    $("#turn").innerHTML = online.error ? `<span class="error">${online.error}</span>` : "Connecting…"
    endTurnButton.disabled = true
    resignButton.disabled = true
    return
  }
  const seat = state.activeSeat
  const mine = online?.seat === seat && !replay
  const whose = mine ? "Your turn" : `${SEAT_NAMES[seat]}'s turn`
  const fog = state.settings.fog ? ` · <span class="fog" title="Fog of war: you see only what your units and properties see">Fog</span>` : ""
  const prefix = replay ? "Replay · " : ""
  $("#turn").innerHTML = prefix + (state.winner === null ? `${dot(seat)}Day ${state.day} · ${whose}${fog}` : `${dot(state.winner)}${SEAT_NAMES[state.winner]} wins`)
  $("#funds").innerHTML = state.players
    .map((p, i) => {
      const you = online?.seat === i && !replay ? " (you)" : ""
      const misses = online?.match?.misses[i] ? ` · missed ${online.match.misses[i]}` : ""
      const funds = p.funds === null ? `<span title="Hidden by fog of war">?</span>` : money(p.funds)
      const doctrine = state.settings.doctrines ? ` <span class="fog" title="Doctrine: decides which units this seat can build">${rules.doctrines[state.settings.doctrines[i]].name}</span>` : ""
      return `<span style="opacity:${p.alive ? 1 : 0.4}">${dot(i)}${SEAT_NAMES[i]}${you}${doctrine}: ${funds}${misses}</span>`
    })
    .join("")
  endTurnButton.disabled = !canAct()
  resignButton.disabled = !canAct()
  $("#doctrine-hint").hidden = state.settings.unitSet !== "doctrines"
  endTurnButton.hidden = !!replay
  resignButton.hidden = !!replay
  $("#presence").hidden = !online || !!replay
  if (online && !replay) {
    const presence = $("#presence")
    presence.hidden = false
    presence.innerHTML = !online.socket
      ? `<span class="error">Reconnecting…</span>`
      : state.players
          .map((_, i) => (i === online!.seat ? "" : `${dot(i)}${SEAT_NAMES[i]} ${online!.connected[i] ? "online" : "offline"}`))
          .join(" ")
  }
  renderClock()
}

/** Time left in the turn, and the page title; called every second in online matches. */
function renderClock() {
  const over = state.winner !== null
  const mine = online?.seat === state.activeSeat
  document.title = replay ? "Replay · Strategy game" : over ? "Strategy game" : mine ? "Your turn · Strategy game" : `${SEAT_NAMES[state.activeSeat]}'s turn · Strategy game`
  const clock = $("#clock")
  const deadline = online?.match?.deadline ?? null
  if (!online || deadline === null || over || replay) {
    clock.hidden = true
    return
  }
  const left = Math.max(0, deadline - (Date.now() + online.skew))
  const sec = Math.ceil(left / 1000)
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const ss = String(sec % 60).padStart(2, "0")
  clock.hidden = false
  clock.textContent = `${h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${ss}`} left`
  clock.classList.toggle("urgent", mine && left < 60_000)
  const myMisses = online.seat === null ? 0 : online.match!.misses[online.seat]
  clock.title = `The turn ends by itself when the time runs out. Two missed deadlines in a row forfeit the match.${myMisses ? ` You have missed ${myMisses}.` : ""}`
}

/** A unit's icon, name, HP, and stats, for the panels. */
function unitCard(unit: Unit): string {
  const type = unitType(unit)
  const cargo = cargoOf(unit)
  const hp = shownHp(unit.hp)
  const status = unit.owner !== state.activeSeat ? "Waiting" : unit.ready ? "Ready" : "Done"
  return `<div class="unit-card">
      ${unitIcon(unit.type, unit.owner, 2)}
      <div>
        <div class="unit-name">${dot(unit.owner)}${type.name}</div>
        <div class="hp"><span class="hp-bar ${hp > 6 ? "" : hp > 3 ? "hurt" : "critical"}"><span style="width:${unit.hp}%"></span></span>${hp} HP <small>${unit.hp} / 100</small></div>
        <div class="status">${status}</div>
      </div>
    </div>
    <dl class="stats">
      <dt>Move</dt><dd>${type.move} (${type.moveType})</dd>
      <dt>Range</dt><dd>${type.range ? (type.range[0] === type.range[1] ? type.range[0] : type.range.join("–")) : "unarmed"}</dd>
      <dt>Vision</dt><dd>${type.vision}</dd>
      <dt>Ammo</dt><dd>${!type.range ? "–" : type.oneWay ? "itself" : unit.ammo === null ? "∞" : `${unit.ammo} / ${type.ammo}`}</dd>
      <dt>Fuel</dt><dd class="wide">${unit.fuel} / ${type.fuel}${type.fuelPerDay ? ` (−${unit.submerged ? type.fuelPerDayHidden : type.fuelPerDay}/day)` : ""}</dd>
      ${type.cargo ? `<dt>Cargo</dt><dd class="wide">${cargo.length ? cargo.map((c) => `${unitType(c).name} (${shownHp(c.hp)})`).join(", ") : "empty"} · ${cargo.length}/${type.cargo.capacity}</dd>` : ""}
      ${special(type) ? `<dt>Special</dt><dd class="wide">${special(type)}</dd>` : ""}
      ${unit.submerged !== undefined ? `<dt>Depth</dt><dd class="wide">${unit.submerged ? "Submerged" : "Surfaced"}</dd>` : ""}
    </dl>`
}

/** Why a unit the player clicked takes no orders now. */
function noOrdersReason(unit: Unit): string {
  if (replay) return "A replay only shows. The tinted tiles show where it could move."
  if (state.winner !== null) return "The match is over."
  if (unit.owner !== viewer()) return "An enemy unit. The tinted tiles show where it can move."
  if (unit.owner !== state.activeSeat) return "It takes orders on your turn."
  if (!unit.ready) return "It has already acted this turn."
  return "Not connected to the match."
}

const itemIcon = (item: MenuItem) => (item.unit ? unitIcon(item.unit, state.activeSeat) : orderIcon(item.icon))

/** The Orders panel: the selected unit with the orders it can take, or the build list of a selected building. */
function renderOrders() {
  const panel = $("#orders")
  const cancel: MenuItem = { label: "Cancel", icon: "cancel", run: () => (clearSelection(), render()) }
  const goBack: MenuItem = { label: "Back", icon: "back", run: back }
  let html: string
  let prompt = ""
  let pressed: MenuItem | null = null
  let items: MenuItem[] = []
  switch (mode.k) {
    case "idle":
      html = `<h2>Orders</h2>`
      prompt = canAct()
        ? "Click one of your units to see its orders here. Click one of your empty Factories, Airports, or Ports to build."
        : "Click a unit to see what it is and where it can move."
      break
    case "inspect":
      html = unitCard(mode.unit)
      prompt = noOrdersReason(mode.unit)
      break
    case "selected":
      html = unitCard(mode.unit)
      prompt = "Click a highlighted tile to move there, or pick an order to act from here."
      pressed = { label: "Move", icon: "move", hint: "Click a highlighted tile", disabled: mode.reach.size < 2, run: () => {} }
      items = [pressed, ...mode.items, cancel]
      break
    case "actions":
      html = unitCard(mode.unit)
      prompt = mode.prompt
      items = [{ label: "Move", icon: "move", hint: mode.path.length > 1 ? "Pick another tile" : "Pick a tile to move to", run: back }, ...mode.items, cancel]
      break
    case "target":
      html = unitCard(mode.unit)
      prompt = "Click a red tile to attack the unit on it. Point at it first to preview the damage."
      items = [goBack]
      break
    case "drop":
      html = unitCard(mode.unit)
      prompt = `Click a blue tile to drop the ${unitType(mode.cargo).name} there.`
      items = [goBack]
      break
    case "build":
      html = `<h2>${terrainAt(state, mode.at).name} (${mode.at.col},${mode.at.row})</h2>`
      prompt = `Pick a unit to build. You have ${money(state.players[state.activeSeat].funds!)}.`
      items = [...mode.items, cancel]
      break
  }
  if (online?.waiting) {
    prompt = "Sending the order…"
    items = []
  }
  panel.innerHTML = `${html}<p class="prompt">${prompt}</p>`
  if (items.length === 0) return
  const list = document.createElement("div")
  list.className = "orders"
  for (const item of items) {
    const button = document.createElement("button")
    button.innerHTML = `${itemIcon(item)}<span class="order-label">${item.label}${item.hint ? `<small>${item.hint}</small>` : ""}</span><span>${item.detail ?? ""}</span>`
    button.disabled = item.disabled ?? false
    if (item === pressed) button.setAttribute("aria-pressed", "true")
    button.addEventListener("click", () => item.run())
    list.append(button)
  }
  panel.append(list)
}

/** The Tile panel: the terrain under the pointer, and the unit there unless the Orders panel already shows it. */
function renderInfo() {
  const selected = mode.k === "idle" || mode.k === "build" ? null : mode.unit
  const tile = hover ?? selected
  const info = $("#info")
  if (!tile) {
    info.innerHTML = `<h2>Tile</h2><p class="hint">Point at a tile to see its terrain and unit.</p>`
    return
  }
  // An imported map in the editor may hold terrain ids the rules do not know.
  const terrain = terrainAt(state, tile) as ReturnType<typeof terrainAt> | undefined
  const property = propertyAt(state, tile)
  let html = `<h2>${terrain?.name ?? state.tiles[key(tile)]} (${tile.col},${tile.row})</h2><dl><dt>Defense</dt><dd>${"★".repeat(terrain?.defense ?? 0) || "none"}</dd>`
  if (property) {
    html += `<dt>Owner</dt><dd>${property.owner === null ? "Neutral" : dot(property.owner) + SEAT_NAMES[property.owner]}</dd>`
    html += `<dt>Capture</dt><dd>${property.capture} / 20</dd>`
  }
  html += "</dl>"
  const unit = visibleUnitAt(tile)
  if (unit && unit.id !== selected?.id) html += unitCard(unit)
  info.innerHTML = html
}

/** The drone rules of 06-drones-and-doctrines.md that apply to a unit type, for the info panel. */
function special(type: ReturnType<typeof unitType>): string {
  const notes: string[] = []
  if (type.class === "drone") notes.push("Drone: cannot end on another player's property")
  if (type.oneWay) notes.push("One-way: destroyed by its own attack")
  if (type.jammable) notes.push("Jammable: half attack near the target's Jammer")
  if (type.jamRadius) notes.push(`Jams enemy drone attacks within ${type.jamRadius} hexes`)
  if (type.canAttackSubmerged) notes.push("Can hit a submerged Submarine")
  if (type.class === "foot" && !type.canCapture) notes.push("Cannot capture")
  return notes.join("<br>")
}

function renderTooltip() {
  const target = mode.k === "target" && hover ? mode.targets.find((u) => sameTile(u, hover!)) : undefined
  if (mode.k !== "target" || !target) {
    tooltip.hidden = true
    return
  }
  const from = mode.path[mode.path.length - 1]
  const preview = damagePreview(state, mode.unit, from, target)
  if (!preview) {
    tooltip.hidden = true
    return
  }
  const range = (min: number, max: number) => (min === max ? `${min}` : `${min}–${max}`)
  const counter = preview.counter ? `Counter: ${range(preview.counter.min, preview.counter.max)} HP` : "No counterattack"
  const jam = jammed(state, { ...mode.unit, col: from.col, row: from.row }, target) ? "<br>Jammed: half attack" : ""
  tooltip.innerHTML = `Damage: ${range(preview.min, preview.max)} HP of ${target.hp}<br>${counter}${jam}`
  const { x, y } = centre(target)
  tooltip.hidden = false
  tooltip.style.left = `${Math.max(0, Math.min(x * scale - tooltip.offsetWidth / 2, mapWidth * scale - tooltip.offsetWidth))}px`
  tooltip.style.top = `${Math.max(0, (y - SIZE) * scale - tooltip.offsetHeight - 4)}px`
}

/** The menu on the map: the choices of the Orders panel again, next to the tile they apply to. */
function renderMenu() {
  if (!menuOnMap || online?.waiting || (mode.k !== "actions" && mode.k !== "build")) {
    menu.hidden = true
    return
  }
  menu.replaceChildren()
  const cancel: MenuItem = { label: "Cancel", icon: "cancel", run: back }
  for (const item of [...mode.items, cancel]) {
    const button = document.createElement("button")
    button.innerHTML = `${itemIcon(item)}<span class="order-label">${item.label}</span><span>${item.detail ?? ""}</span>`
    button.disabled = item.disabled ?? false
    button.addEventListener("click", () => item.run())
    menu.append(button)
  }
  menu.hidden = false
  const at = centre(mode.k === "build" ? mode.at : mode.path[mode.path.length - 1])
  const x = at.x * scale
  const y = at.y * scale
  const hex = SIZE * scale
  const left = x + hex + menu.offsetWidth > mapWidth * scale ? x - hex - menu.offsetWidth : x + hex
  menu.style.left = `${Math.max(0, left)}px`
  menu.style.top = `${Math.max(0, Math.min(y - hex, mapHeight * scale - menu.offsetHeight))}px`
}

function render() {
  draw()
  if (!editing) {
    renderHeader()
    renderOrders()
  }
  renderInfo()
  renderMenu()
  renderTooltip()
}

function showBanner(text: string, color: string) {
  banner.textContent = text
  banner.style.color = color
  banner.hidden = false
  banner.style.animation = "none"
  void banner.offsetWidth
  banner.style.animation = ""
}
banner.addEventListener("animationend", () => (banner.hidden = true))

function addLog(text: string) {
  const li = document.createElement("li")
  li.textContent = text
  logList.append(li)
  logList.scrollTop = logList.scrollHeight
}

// ---- Commands ----

/** A random unit id for a build under fog. */
function randomUnitId(): number {
  return (crypto.getRandomValues(new Uint32Array(1))[0] % MAX_UNIT_ID) + 1
}

/** A luck roll from 0 to 9, each equally likely. */
function rollLuck(): number {
  const byte = new Uint8Array(1)
  do crypto.getRandomValues(byte)
  while (byte[0] >= 250)
  return byte[0] % 10
}

function describe(e: GameEvent, before: GameState): string | null {
  const unit = (id: number) => findUnit(state, id) ?? findUnit(before, id)
  const name = (id: number | null) => {
    const u = id === null ? undefined : unit(id)
    return u ? `${SEAT_NAMES[u.owner]} ${rules.units[u.type].name}` : "An unseen unit"
  }
  switch (e.e) {
    case "moved":
      return null
    case "attacked":
      return `${name(e.attacker)} ${e.counter ? "counterattacks" : "attacks"} ${name(e.defender)}: ${e.damage} damage, ${e.hp} HP left`
    case "destroyed":
      return `${name(e.unit)} ${e.reason === "fuel" ? "ran out of fuel and crashed" : e.reason === "transport" ? "lost with its transport" : "destroyed"}`
    case "ambushed":
      return `${name(e.unit)} is ambushed by a hidden ${name(e.by)}`
    case "loaded":
      return `${name(e.unit)} boards the ${unit(e.into) ? rules.units[unit(e.into)!.type].name : "transport"}`
    case "unloaded":
      return `${name(e.unit)} unloaded at (${e.to.col},${e.to.row})`
    case "supplied":
      return `${name(e.unit)} resupplies ${e.units.length} unit${e.units.length === 1 ? "" : "s"}`
    case "resupplied":
      return `${e.units.length} unit${e.units.length === 1 ? "" : "s"} resupplied`
    case "submerged":
      return `${name(e.unit)} ${e.submerged ? "dives" : "surfaces"}`
    case "captureProgress":
      return `Capturing (${e.at.col},${e.at.row}): ${e.points} points left`
    case "captured":
      return `${SEAT_NAMES[e.seat]} captures the ${propertyAt(before, e.at)!.type.toUpperCase()} at (${e.at.col},${e.at.row})`
    case "joined":
      return `${name(e.unit)} joins up: ${e.hp} HP${e.refund ? `, ${money(e.refund)} refunded` : ""}`
    case "buildBlocked":
      return `Build at (${e.at.col},${e.at.row}) blocked by a hidden unit`
    case "built":
      return `${name(e.unit)} built for ${money(e.cost)}`
    case "repaired":
      return `${name(e.unit)} repaired to ${e.hp} HP for ${money(e.cost)}`
    case "turnStarted":
      return `Day ${e.day}: ${SEAT_NAMES[e.seat]}'s turn${e.income === null ? "" : `, income ${money(e.income)}`}`
    case "eliminated":
      return `${SEAT_NAMES[e.seat]} is eliminated: ${e.reason === "hq" ? `HQ captured${e.capturer === undefined ? "" : ` by ${SEAT_NAMES[e.capturer]}`}` : e.reason === "resign" ? "resigned or forfeited" : "no units left"}`
    case "matchOver":
      return `${SEAT_NAMES[e.winner]} wins the match`
  }
}

function run(command: Command) {
  if (online) {
    if (online.socket?.readyState !== WebSocket.OPEN) {
      addLog("Not connected; the order was not sent")
      return
    }
    online.socket.send(JSON.stringify({ t: "command", id: online.nextId++, command } satisfies ClientMessage))
    // Keep showing the planned move until the server's events or rejection arrive.
    online.waiting = true
    render()
    return
  }
  const rolls = [
    ...Array.from({ length: luckRollsNeeded(command) }, rollLuck),
    ...Array.from({ length: idRollsNeeded(full, command) }, randomUnitId),
  ]
  const before = full
  let result: ReturnType<typeof apply>
  try {
    result = apply(full, command, rolls)
  } catch (e) {
    // The menus come from the seat's view, so this should not happen; if it does, refuse as online play does.
    addLog(`Not allowed: ${(e as Error).message}`)
    back()
    return
  }
  hotLog.push({ seq: hotLog.length + 1, seat: before.activeSeat, command, rolls, auto: false, at: Date.now() })
  full = result.state
  state = playerView(full, full.activeSeat)
  clearSelection()
  playback = null
  if (full.settings.fog) {
    // Each seat keeps the log it would get online; the next player sees only theirs.
    full.players.forEach((_, seat) => {
      for (const e of eventsFor(before, full, result.events, seat)) {
        const text = describeFor(e, before, seat)
        if (text) seatLogs[seat].push(text)
      }
    })
    if (full.activeSeat !== before.activeSeat && full.winner === null) {
      handover = true
      showHandover()
    } else showLog(full.activeSeat)
  } else {
    for (const e of result.events) {
      const text = describe(e, before)
      if (text) addLog(text)
    }
  }
  // The player at the screen watches what their seat saw of the order; a handover hides the map instead.
  if (!handover) play(eventsFor(before, full, result.events, full.activeSeat), playerView(before, full.activeSeat), true)
  for (const e of result.events) {
    if (e.e === "turnStarted" && !handover) showBanner(`Day ${e.day} · ${SEAT_NAMES[e.seat]}'s turn`, SEAT_COLORS[e.seat])
  }
  if (full.winner !== null) {
    state = full
    showGameOver(result.events)
  }
  render()
}

/** Describes an event as `seat` would read it, naming units from that seat's views before and after. */
function describeFor(e: GameEvent, before: GameState, seat: number): string | null {
  return describeIn(e, playerView(before, seat), playerView(full, seat))
}

/** Describes an event of the command that turned `before` into `after`, naming units from those states. */
function describeIn(e: GameEvent, before: GameState, after: GameState): string | null {
  const shown = state
  state = after
  try {
    return describe(e, before)
  } finally {
    state = shown
  }
}

function showLog(seat: number) {
  logList.replaceChildren()
  for (const text of seatLogs[seat]) addLog(text)
}

/** Hot-seat under fog: covers the map until the next player is at the screen. */
function showHandover() {
  const seat = full.activeSeat
  handoverPanel.innerHTML = `<div><h1 style="color:${SEAT_COLORS[seat]}">${SEAT_NAMES[seat]}'s turn</h1><p>Day ${full.day}. Pass the screen to ${SEAT_NAMES[seat]}; the other side is hidden.</p><button>Show ${SEAT_NAMES[seat]}'s map</button></div>`
  handoverPanel.hidden = false
  logList.replaceChildren()
  handoverPanel.querySelector("button")!.addEventListener("click", () => {
    handover = false
    handoverPanel.hidden = true
    showLog(seat)
    showBanner(`Day ${full.day} · ${SEAT_NAMES[seat]}'s turn`, SEAT_COLORS[seat])
    render()
  })
}

function order(unit: Unit, path: Tile[], action: Action) {
  run({ c: "order", unit: unit.id, path, action })
}

// ---- Input ----

function clearSelection() {
  mode = { k: "idle" }
  menuOnMap = false
}

/** Whether the player can build on a tile now: one of their own production buildings, with no unit on it. */
function canBuildAt(t: Tile): boolean {
  const property = propertyAt(state, t)
  return !!property && property.owner === state.activeSeat && ["factory", "airport", "port"].includes(property.type) && !visibleUnitAt(t) && canAct()
}

/** Selects a unit: one that can take orders shows its move range and its orders, any other only its move range. */
function selectUnit(unit: Unit) {
  const reach = reachable(state, unit)
  if (unit.owner === state.activeSeat && unit.ready && canAct()) {
    mode = { k: "selected", unit, reach, items: actionItems(unit, [{ col: unit.col, row: unit.row }]) }
  } else {
    mode = { k: "inspect", unit, reach }
  }
}

function selectAt(t: Tile) {
  clearSelection()
  const unit = visibleUnitAt(t)
  if (unit) selectUnit(unit)
  else if (canBuildAt(t)) openBuild(t)
}

/** The orders `unit` can take at the end of `path`. */
function actionItems(unit: Unit, path: Tile[]): MenuItem[] {
  const ok = (action: Action) => validate(state, state.activeSeat, { c: "order", unit: unit.id, path, action }) === null
  const end = path[path.length - 1]
  const targets = attackTargets(state, unit, end, path.length > 1).filter((t) =>
    ok({ a: "attack", target: { col: t.col, row: t.row } }),
  )
  const items: MenuItem[] = []
  if (targets.length > 0) {
    items.push({
      label: "Attack",
      icon: "attack",
      hint: "Then click a target in range",
      run: () => {
        mode = { k: "target", unit, path, targets }
        render()
      },
    })
  }
  if (ok({ a: "capture" })) {
    const points = propertyAt(state, end)!.capture
    const left = points - shownHp(unit.hp)
    const hint = left <= 0 ? "Takes this property now" : `Capture points ${points} → ${left}`
    items.push({ label: "Capture", icon: "capture", hint, run: () => order(unit, path, { a: "capture" }) })
  }
  if (ok({ a: "load" })) items.push({ label: "Load", icon: "load", hint: "Board the transport", run: () => order(unit, path, { a: "load" }) })
  if (ok({ a: "join" })) items.push({ label: "Join", icon: "join", hint: "Merge into the damaged unit", run: () => order(unit, path, { a: "join" }) })
  if (cargoOf(unit).some((c) => dropTiles(unit, path, [], c).length > 0)) {
    items.push({ label: "Unload", icon: "unload", hint: "Drop cargo on a tile next to this one", run: () => openUnload(unit, path, []) })
  }
  if (ok({ a: "supply" })) items.push({ label: "Supply", icon: "supply", hint: "Refuel and rearm the units next to this one", run: () => order(unit, path, { a: "supply" }) })
  if (ok({ a: "dive" })) items.push({ label: "Dive", icon: "dive", hint: "Hide under water; burns more fuel", run: () => order(unit, path, { a: "dive" }) })
  if (ok({ a: "surface" })) items.push({ label: "Surface", icon: "surface", hint: "Come up; burns less fuel", run: () => order(unit, path, { a: "surface" }) })
  if (ok({ a: "wait" })) items.push({ label: "Wait", icon: "wait", hint: "End this unit's turn", run: () => order(unit, path, { a: "wait" }) })
  return items
}

function openActions(unit: Unit, path: Tile[]) {
  const prompt = path.length > 1 ? "Pick an order for the unit at its new tile." : "Pick an order for the unit."
  mode = { k: "actions", unit, path, prompt, items: actionItems(unit, path) }
}

/** Tiles where `cargo` can be dropped, on top of the drops already chosen. */
function dropTiles(unit: Unit, path: Tile[], drops: Drop[], cargo: Unit): Tile[] {
  return neighbours(path[path.length - 1]).filter(
    (to) =>
      inBounds(state, to) &&
      validate(state, state.activeSeat, { c: "order", unit: unit.id, path, action: { a: "unload", drops: [...drops, { unit: cargo.id, to }] } }) === null,
  )
}

/** Lists the cargo still to drop; picking one shows where it can go. Once a drop is chosen, Done unloads. */
function openUnload(unit: Unit, path: Tile[], drops: Drop[]) {
  const remaining = cargoOf(unit).filter((c) => !drops.some((d) => d.unit === c.id))
  const items: MenuItem[] = remaining.map((cargo) => {
    const tiles = dropTiles(unit, path, drops, cargo)
    return {
      label: `Drop ${unitType(cargo).name}`,
      detail: `HP ${shownHp(cargo.hp)}`,
      icon: "unload",
      unit: cargo.type,
      disabled: tiles.length === 0,
      run: () => {
        mode = { k: "drop", unit, path, drops, cargo, tiles }
        render()
      },
    }
  })
  if (drops.length > 0) items.push({ label: "Done", icon: "done", hint: "Unload the cargo placed so far", run: () => order(unit, path, { a: "unload", drops }) })
  const prompt = drops.length > 0 ? "Pick more cargo to drop, or Done." : "Pick the cargo to drop."
  mode = { k: "actions", unit, path, prompt, items }
  render()
}

function openBuild(at: Tile) {
  const seat = state.activeSeat
  const builds = propertyAt(state, at)!.type
  const items: MenuItem[] = buildableUnits(state, seat).filter((id) => rules.units[id].builtAt === builds).map((id) => ({
    label: rules.units[id].name,
    detail: money(rules.units[id].cost),
    icon: "build",
    unit: id,
    disabled: validate(state, seat, { c: "build", at, type: id }) !== null,
    run: () => run({ c: "build", at, type: id }),
  }))
  mode = { k: "build", at, items }
}

/** Steps back one stage: target or drop → orders → selected → nothing. */
function back() {
  if (mode.k === "target" || mode.k === "drop") {
    // Back to the list the order was picked from, which was the Orders panel's if the unit had not moved and no menu was open.
    if (menuOnMap || mode.path.length > 1) openActions(mode.unit, mode.path)
    else selectUnit(mode.unit)
  } else if (mode.k === "actions") {
    menuOnMap = false
    selectUnit(mode.unit)
  } else {
    clearSelection()
  }
  render()
}

canvas.addEventListener("click", (ev) => {
  const t = tileFromEvent(ev)
  if (editing || !t) return
  if (replay) {
    // A replay only shows: clicking a unit shows its move range.
    selectAt(t)
    render()
    return
  }
  if (state.winner !== null || online?.waiting) return
  // A click does not wait for the playback: it ends it and counts on the map as it now is.
  playback = null
  switch (mode.k) {
    case "idle":
    case "inspect":
    case "build":
      selectAt(t)
      break
    case "selected":
      if (mode.reach.has(key(t)) && canEndOn(state, mode.unit, t)) {
        const path = pathTo(state, mode.reach, t)!
        menuOnMap = true
        walk = MOTION && path.length > 1 ? { path, start: performance.now() } : null
        openActions(mode.unit, path)
      } else {
        selectAt(t)
      }
      break
    case "actions":
      back()
      return
    case "drop": {
      const { unit, path, drops, cargo } = mode
      if (!mode.tiles.some((d) => sameTile(d, t))) {
        openUnload(unit, path, drops)
        break
      }
      const next = [...drops, { unit: cargo.id, to: t }]
      const more = cargoOf(unit).some((c) => !next.some((d) => d.unit === c.id) && dropTiles(unit, path, next, c).length > 0)
      if (more) openUnload(unit, path, next)
      else order(unit, path, { a: "unload", drops: next })
      break
    }
    case "target": {
      const target = mode.targets.find((u) => sameTile(u, t))
      if (target) order(mode.unit, mode.path, { a: "attack", target: t })
      else openActions(mode.unit, mode.path)
      break
    }
  }
  render()
})

canvas.addEventListener("mousemove", (ev) => {
  const t = tileFromEvent(ev)
  if (t && hover && sameTile(t, hover)) return
  hover = t
  if (editing && painting && t) paint(t)
  render()
})

canvas.addEventListener("mousedown", (ev) => {
  const t = tileFromEvent(ev)
  if (!editing || !t || ev.button !== 0) return
  painting = true
  paint(t)
  render()
})
addEventListener("mouseup", () => (painting = false))

canvas.addEventListener("mouseleave", () => {
  hover = null
  render()
})

// A right-click opens the menu on the map for one of the player's units that can take orders, or for
// one of their production buildings; anywhere else, and while that menu is open, it steps back.
canvas.addEventListener("contextmenu", (ev) => {
  ev.preventDefault()
  if (editing) return
  const t = tileFromEvent(ev)
  const choosing = mode.k === "actions" || mode.k === "target" || mode.k === "drop" || (mode.k === "build" && menuOnMap)
  if (t && !choosing && !online?.waiting) {
    selectAt(t)
    const picked: Mode = mode
    if (picked.k === "selected") openActions(picked.unit, [{ col: picked.unit.col, row: picked.unit.row }])
    if (picked.k === "selected" || picked.k === "build") {
      menuOnMap = true
      render()
      return
    }
    clearSelection()
  }
  back()
})

addEventListener("resize", () => {
  sizeCanvas(true)
  render()
})

document.addEventListener("keydown", (ev) => {
  if (replay && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
    replayGo(replay.step + (ev.key === "ArrowLeft" ? -1 : 1))
    return
  }
  if (ev.key === "Escape" && !online?.waiting) back()
})

endTurnButton.addEventListener("click", () => run({ c: "endTurn" }))
resignButton.addEventListener("click", () => {
  if (confirm("Resign the match? Your units are removed and your properties become neutral.")) run({ c: "resign" })
})

const HOW: Record<string, string> = {
  hq: "by capturing the enemy HQ",
  rout: "by destroying every enemy unit",
  resign: "by resignation or forfeit",
}

function showGameOver(events: GameEvent[]) {
  const winner = state.winner!
  const elimination = events.find((e) => e.e === "eliminated")
  const how = elimination?.e === "eliminated" ? `, ${HOW[elimination.reason]}` : ""
  const overlay = $("#game-over")
  overlay.innerHTML = `<div><h1 style="color:${SEAT_COLORS[winner]}">${SEAT_NAMES[winner]} wins</h1><p>on day ${state.day}${how}.</p><button>${online ? "View the map" : "New match"}</button> <button class="secondary">Watch the replay</button></div>`
  overlay.hidden = false
  const [close, watch] = Array.from(overlay.querySelectorAll("button"))
  close.addEventListener("click", () => {
    overlay.hidden = true
    if (!online) newMatch()
  })
  watch.addEventListener("click", () => {
    overlay.hidden = true
    if (online) void openReplay(online.matchId, true)
    else startReplay(hotStart, hotLog, () => (state = full))
  })
}

const DOCTRINES = Object.keys(rules.doctrines)

/**
 * Keeps one doctrine choice per seat in `box`, named `doctrine0`, `doctrine1`, …, keeping earlier picks.
 * Red defaults to Conventional and the other seats to Drone, the matchup the spec playtests.
 */
function doctrineFields(box: HTMLElement, seats: number, onChange?: () => void) {
  const before = Array.from(box.querySelectorAll("select"), (s) => s.value)
  if (before.length === seats) return
  box.replaceChildren()
  for (let seat = 0; seat < seats; seat++) {
    const label = document.createElement("label")
    label.innerHTML = `<span>${dot(seat)}${SEAT_NAMES[seat]}</span>`
    const select = document.createElement("select")
    select.name = `doctrine${seat}`
    for (const id of DOCTRINES) select.add(new Option(rules.doctrines[id].name, id))
    select.value = before[seat] ?? (seat === 0 ? "conventional" : "drone")
    if (onChange) select.addEventListener("change", onChange)
    label.append(select)
    box.append(label)
  }
}

/** The unit set settings chosen in a unit set select and its doctrine choices; nothing for Classic. */
function unitSetSettings(unitSet: string, box: HTMLElement) {
  return unitSet === "doctrines" ? { unitSet: "doctrines" as const, doctrines: Array.from(box.querySelectorAll("select"), (s) => s.value) } : {}
}

function newMatch() {
  if (replay) {
    replay.back = null
    stopReplay()
  }
  const map = hotMaps[Number(mapChoice.value)]
  doctrineChoice.hidden = unitSetChoice.value !== "doctrines"
  doctrineFields(doctrineChoice, map.seats, newMatch)
  full = createGame(map, { fog: fogChoice.checked, ...unitSetSettings(unitSetChoice.value, doctrineChoice) })
  state = playerView(full, full.activeSeat)
  hotStart = full
  hotLog = []
  seatLogs = full.players.map(() => [])
  handover = false
  handoverPanel.hidden = true
  sizeCanvas()
  clearSelection()
  playback = null
  pops = []
  logList.replaceChildren()
  addLog(`Day 1: ${SEAT_NAMES[0]}'s turn, income ${money(full.players[0].funds!)}`)
  seatLogs[0].push(`Day 1: ${SEAT_NAMES[0]}'s turn, income ${money(full.players[0].funds!)}`)
  showBanner(`Day 1 · ${SEAT_NAMES[0]}'s turn`, SEAT_COLORS[0])
  render()
}

// ---- Online matches ----

interface Online {
  matchId: string
  token: string
  /** Null until the server accepts the seat token. */
  seat: number | null
  seq: number
  match: MatchInfo | null
  /** Server clock minus local clock, in ms. */
  skew: number
  connected: boolean[]
  socket: WebSocket | null
  /** A command was sent and its events or rejection have not arrived. */
  waiting: boolean
  nextId: number
  retries: number
  /** Set when the server refuses the connection for good, such as a wrong seat link. */
  error: string | null
}

let online: Online | null = null

/** Whether this tab may give orders now: always in hot-seat; online, only on its own seat's turn; never in a replay or the editor. */
function canAct(): boolean {
  if (state.winner !== null || replay || editing) return false
  if (!online) return true
  return online.seat === state.activeSeat && !online.waiting && online.socket?.readyState === WebSocket.OPEN
}

function startOnline(matchId: string) {
  const stored = `seat:${matchId}`
  const token = location.hash.slice(1) || localStorage.getItem(stored)
  online = { matchId, token: token ?? "", seat: null, seq: -1, match: null, skew: 0, connected: [], socket: null, waiting: false, nextId: 1, retries: 0, error: null }
  $("#board").hidden = true
  resignButton.hidden = false
  mapChoice.parentElement!.hidden = true
  fogChoice.parentElement!.hidden = true
  unitSetChoice.parentElement!.hidden = true
  doctrineChoice.hidden = true
  $("#new-match").hidden = true
  $("#editor-link").hidden = true
  if (!token) {
    online.error = "Open this match with its seat link."
    render()
    return
  }
  localStorage.setItem(stored, token)
  // A page left for another one can stay alive in the back/forward cache with its socket open, which
  // would show this seat as online. Close the socket when the page is hidden; reconnect if it returns.
  addEventListener("pagehide", () => {
    const ws = online!.socket
    online!.socket = null
    ws?.close(1000, "page hidden")
  })
  addEventListener("pageshow", (ev) => {
    if (ev.persisted && !online!.socket) connect()
  })
  connect()
  setInterval(renderClock, 1000)
  render()
}

function connect() {
  const o = online!
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/matches/${o.matchId}/ws`)
  o.socket = ws
  ws.addEventListener("open", () => ws.send(JSON.stringify({ t: "hello", token: o.token, lastSeq: o.seq } satisfies ClientMessage)))
  ws.addEventListener("message", (ev) => receive(JSON.parse(ev.data)))
  ws.addEventListener("close", () => {
    if (o.socket !== ws) return
    o.socket = null
    o.waiting = false
    if (!o.error) setTimeout(connect, Math.min(10_000, 500 * 2 ** o.retries++))
    render()
  })
}

function setMatch(match: MatchInfo) {
  online!.match = match
  online!.skew = match.now - Date.now()
}

function receive(msg: ServerMessage<GameState>) {
  const o = online!
  switch (msg.t) {
    case "welcome": {
      if (replay) {
        // A reconnect while watching the replay: show the fresh view once the replay closes.
        const view = msg.view
        replay.back = () => (state = view)
        break
      }
      const first = o.seat === null
      o.seat = msg.seat
      o.seq = msg.seq ?? -1
      o.retries = 0
      setMatch(msg.match)
      state = msg.view
      clearSelection()
      playback = null
      $("#board").hidden = false
      addLog(first ? `Joined as ${SEAT_NAMES[msg.seat]}` : "Reconnected")
      if (first && state.winner === null) showBanner(`You are ${SEAT_NAMES[msg.seat]}`, SEAT_COLORS[msg.seat])
      if (state.winner !== null) showGameOver([])
      break
    }
    case "events": {
      const before = state
      // Events that answer this tab's own command; any others are another seat's orders.
      const planned = o.waiting
      o.seq = msg.seq ?? -1
      o.waiting = false
      setMatch(msg.match)
      state = msg.view
      clearSelection()
      play(msg.events, before, planned)
      for (const e of msg.events) {
        const text = describe(e, before)
        if (text) addLog(text)
        if (e.e === "eliminated" && e.seat === o.seat && state.winner === null) showBanner("You are eliminated", SEAT_COLORS[e.seat])
        if (e.e === "turnStarted") {
          const whose = e.seat === o.seat ? "Your turn" : `${SEAT_NAMES[e.seat]}'s turn`
          showBanner(`Day ${e.day} · ${whose}`, SEAT_COLORS[e.seat])
        }
      }
      if (state.winner !== null) showGameOver(msg.events)
      break
    }
    case "rejected":
      o.waiting = false
      addLog(`Not allowed: ${msg.reason}`)
      back()
      break
    case "presence":
      o.connected = msg.connected
      break
    case "error":
      o.error = msg.reason
      break
  }
  render()
}

/** The hot-seat page's form for creating an online match on the server. */
function setUpCreateForm() {
  const form = $<HTMLFormElement>("#create")
  const links = $("#links")
  $("#online").hidden = false
  const map = form.elements.namedItem("map") as HTMLSelectElement
  for (const m of MAPS) map.add(new Option(m.name, m.name))
  const type = form.elements.namedItem("type") as HTMLSelectElement
  const deadline = form.elements.namedItem("turnSeconds") as HTMLSelectElement
  type.addEventListener("change", () => (deadline.value = type.value === "live" ? "600" : "86400"))
  const unitSet = form.elements.namedItem("unitSet") as HTMLSelectElement
  const doctrines = $("#create-doctrines")
  const showDoctrines = () => {
    doctrines.hidden = unitSet.value !== "doctrines"
    $("#create-doctrines-hint").hidden = unitSet.value !== "doctrines"
    doctrineFields(doctrines, MAPS.find((m) => m.name === map.value)!.seats)
  }
  unitSet.addEventListener("change", showDoctrines)
  map.addEventListener("change", showDoctrines)
  showDoctrines()
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault()
    const data = new FormData(form)
    const turnSeconds = data.get("turnSeconds") === "none" ? null : Number(data.get("turnSeconds"))
    links.textContent = "Creating…"
    try {
      const res = await fetch("/api/matches", { method: "POST", body: JSON.stringify({ map: data.get("map"), type: data.get("type"), turnSeconds, fog: data.get("fog") === "on", ...unitSetSettings(unitSet.value, doctrines) }) })
      if (!res.ok) throw new Error(`the server answered ${res.status}`)
      const { matchId, tokens } = (await res.json()) as CreateMatchResponse
      links.replaceChildren()
      tokens.forEach((token, seat) => {
        const url = `${location.origin}/m/${matchId}#${token}`
        const row = document.createElement("div")
        row.innerHTML = `<div>${dot(seat)}${SEAT_NAMES[seat]}${seat === 0 ? " (keep this one)" : " (send to a friend)"}</div><div class="link"><input readonly><button type="button" class="secondary">Copy</button>${seat === 0 ? `<a target="_blank">Open</a>` : ""}</div>`
        row.querySelector("input")!.value = url
        row.querySelector("button")!.addEventListener("click", () => navigator.clipboard.writeText(url))
        const open = row.querySelector("a")
        if (open) open.href = url
        links.append(row)
      })
    } catch (e) {
      links.innerHTML = `<p class="error">Could not create the match: ${(e as Error).message}. Online play needs the game server (pnpm --filter @game/server dev).</p>`
    }
  })
}

// ---- Replays (milestone 6) ----

interface Replay {
  /** The full state before the first command and after each command. */
  states: GameState[]
  /** The full events of each command; index 0 is empty. */
  events: GameEvent[][]
  log: LogEntry[]
  step: number
  /** The seat whose view is shown, or null for everything. */
  seat: number | null
  timer: number | null
  /** Log lines with the step each belongs to, by the seat they are told to ("null" for everyone). */
  lines: Map<string, { step: number; text: string }[]>
  /** Restores what the page showed before the replay; null when there is nothing to go back to. */
  back: (() => void) | null
  savedLog: Element[]
}

let replay: Replay | null = null
const replaySeat = $<HTMLSelectElement>("#replay-seat")
const replayRange = $<HTMLInputElement>("#replay-step")
const replayPlay = $<HTMLButtonElement>("#replay-play")

/** Fetches a finished online match's replay; the server refuses it while the match runs. */
async function openReplay(matchId: string, canGoBack: boolean) {
  try {
    const res = await fetch(`/api/matches/${matchId}/replay`)
    const body = await res.json()
    if (!res.ok) throw new Error(body.error ?? `the server answered ${res.status}`)
    const r = body as ReplayResponse<GameState>
    const view = state
    $("#board").hidden = false
    startReplay(r.start, r.log, canGoBack ? () => (state = view) : null)
  } catch (e) {
    const text = `No replay: ${(e as Error).message}`
    if (canGoBack) addLog(text)
    else $("#turn").innerHTML = `<span class="error">${text}</span>`
  }
}

/** Replays `log` from `start` with the engine, which gives the full state after every command. */
function startReplay(start: GameState, log: LogEntry[], back: (() => void) | null) {
  const states = [start]
  const events: GameEvent[][] = [[]]
  const savedLog = Array.from(logList.children)
  logList.replaceChildren()
  try {
    for (const entry of log) {
      const r = apply(states.at(-1)!, entry.command, entry.rolls)
      states.push(r.state)
      events.push(r.events)
    }
  } catch (e) {
    addLog(`The replay stops after command ${states.length - 1}: ${(e as Error).message}`)
  }
  replay = { states, events, log, step: 0, seat: null, timer: null, lines: new Map(), back, savedLog }
  clearSelection()
  playback = null
  pops = []
  handoverPanel.hidden = true
  $("#replay").hidden = false
  $("#replay-close").hidden = !back
  replaySeat.replaceChildren(new Option("Everyone", ""), ...start.players.map((_, i) => new Option(SEAT_NAMES[i], String(i))))
  replayRange.max = String(states.length - 1)
  sizeCanvas()
  replayGo(0)
}

function stopReplay() {
  if (!replay) return
  if (replay.timer !== null) clearInterval(replay.timer)
  const { back, savedLog } = replay
  replay = null
  $("#replay").hidden = true
  clearSelection()
  logList.replaceChildren(...savedLog)
  back?.()
  render()
}

/** Shows the state after `step` commands, as everyone or as the chosen seat saw it. */
function replayGo(step: number) {
  const r = replay!
  r.step = Math.max(0, Math.min(r.states.length - 1, step))
  const full = r.states[r.step]
  state = r.seat === null ? full : playerView(full, r.seat)
  clearSelection()
  const entry = r.log[r.step - 1]
  const by = entry ? ` · ${SEAT_NAMES[entry.seat]}: ${entry.command.c}${entry.auto ? " (missed deadline)" : ""}` : ""
  $("#replay-status").textContent = `Command ${r.step} of ${r.states.length - 1}${by}`
  replayRange.value = String(r.step)
  logList.replaceChildren()
  for (const line of replayLines(r.seat)) if (line.step <= r.step) addLog(line.text)
  render()
}

/** The log as `seat` was told it, or all of it for everyone; computed once per seat. */
function replayLines(seat: number | null) {
  const r = replay!
  let lines = r.lines.get(String(seat))
  if (lines) return lines
  lines = [{ step: 0, text: `Day 1: ${SEAT_NAMES[r.states[0].activeSeat]}'s turn` }]
  for (let i = 1; i < r.states.length; i++) {
    const [before, after] = [r.states[i - 1], r.states[i]]
    const events = seat === null ? r.events[i] : eventsFor(before, after, r.events[i], seat)
    const [b, a] = seat === null ? [before, after] : [playerView(before, seat), playerView(after, seat)]
    for (const e of events) {
      const text = describeIn(e, b, a)
      if (text) lines.push({ step: i, text })
    }
  }
  r.lines.set(String(seat), lines)
  return lines
}

/** Steps after which a turn has started, and 0. */
function turnSteps(): number[] {
  return replay!.events.flatMap((events, i) => (i === 0 || events.some((e) => e.e === "turnStarted") ? [i] : []))
}

function replayPause() {
  if (replay?.timer != null) clearInterval(replay.timer)
  if (replay) replay.timer = null
  replayPlay.textContent = "Play"
}

$("#replay-first").addEventListener("click", () => replayGo(0))
$("#replay-last").addEventListener("click", () => replayGo(Infinity))
$("#replay-prev").addEventListener("click", () => replayGo(replay!.step - 1))
$("#replay-next").addEventListener("click", () => replayGo(replay!.step + 1))
$("#replay-prev-turn").addEventListener("click", () => replayGo(turnSteps().filter((k) => k < replay!.step).at(-1) ?? 0))
$("#replay-next-turn").addEventListener("click", () => replayGo(turnSteps().find((k) => k > replay!.step) ?? Infinity))
replayRange.addEventListener("input", () => replayGo(Number(replayRange.value)))
replaySeat.addEventListener("change", () => {
  replay!.seat = replaySeat.value === "" ? null : Number(replaySeat.value)
  replayGo(replay!.step)
})
replayPlay.addEventListener("click", () => {
  const r = replay!
  if (r.timer !== null) return replayPause()
  if (r.step === r.states.length - 1) replayGo(0)
  replayPlay.textContent = "Pause"
  r.timer = setInterval(() => (r.step < r.states.length - 1 ? replayGo(r.step + 1) : replayPause()), 700) as unknown as number
})
$("#replay-close").addEventListener("click", () => {
  replayPause()
  stopReplay()
})

function hideHotSeatControls() {
  for (const el of [mapChoice.parentElement!, fogChoice.parentElement!, unitSetChoice.parentElement!, doctrineChoice, $("#new-match"), $("#editor-link")]) el.hidden = true
}

// ---- Map editor (milestone 6) ----

let editing = false
let painting = false
let ed: MapFile = blankMap(20, 16, 2)
let edTerrain = "plains"
const edOwner = $<HTMLSelectElement>("#ed-owner")
const edUnit = $<HTMLSelectElement>("#ed-unit")
const edNote = $("#ed-note")

/** Plains with an HQ and a Factory in a corner for each seat, so a new map starts close to valid. */
function blankMap(width: number, height: number, seats: number): MapFile {
  const map: MapFile = { name: "New map", width, height, seats, tiles: Array<string>(width * height).fill("plains"), properties: [], units: [] }
  const corners = [
    [1, 1, 1],
    [width - 2, height - 2, -1],
    [width - 2, 1, -1],
    [1, height - 2, 1],
  ]
  corners.slice(0, seats).forEach(([col, row, dir], seat) => {
    for (const [type, c] of [["hq", col], ["factory", col + dir]] as const) {
      map.tiles[row * width + c] = type
      map.properties.push({ col: c, row, type, owner: seat })
    }
  })
  return map
}

/** The map saved by the editor, valid or not; null when there is none or it is not a map's shape. */
function savedMap(): MapFile | null {
  try {
    return asMap(JSON.parse(localStorage.getItem(EDITOR_KEY) ?? "null"))
  } catch {
    return null
  }
}

/** Checks the shape the editor needs to draw a map; the engine's validation judges the rest. */
function asMap(v: unknown): MapFile | null {
  const m = v as MapFile
  if (typeof m !== "object" || m === null || !Number.isInteger(m.width) || !Number.isInteger(m.height) || !Array.isArray(m.tiles)) return null
  if (m.width < 1 || m.height < 1 || m.width > 40 || m.height > 40 || m.tiles.length !== m.width * m.height) return null
  return {
    name: typeof m.name === "string" ? m.name : "Imported map",
    width: m.width,
    height: m.height,
    seats: Number.isInteger(m.seats) ? m.seats : 2,
    tiles: m.tiles.map(String),
    properties: Array.isArray(m.properties) ? m.properties : [],
    units: Array.isArray(m.units) ? m.units : [],
  }
}

/** A drawable game state for the map being edited, which may be invalid; units of unknown types are left out. */
function editorView(m: MapFile): GameState {
  return {
    mapName: m.name,
    width: m.width,
    height: m.height,
    tiles: m.tiles,
    properties: m.properties.map((p) => ({ ...p, capture: CAPTURE_POINTS })),
    units: m.units
      .filter((u) => rules.units[u.type] && SEAT_COLORS[u.owner])
      .map((u, i) => ({ id: i + 1, type: u.type, owner: u.owner, col: u.col, row: u.row, hp: MAX_HP, fuel: rules.units[u.type].fuel, ammo: rules.units[u.type].ammo, ready: true })),
    players: Array.from({ length: Math.max(0, Math.min(4, m.seats)) }, () => ({ funds: 0, alive: true, hadUnit: false })),
    settings: { ...DEFAULT_SETTINGS },
    day: 1,
    activeSeat: 0,
    nextUnitId: m.units.length + 1,
    winner: null,
  }
}

function paint(t: Tile) {
  const tool = document.querySelector<HTMLInputElement>('input[name="ed-tool"]:checked')!.value
  const owner = edOwner.value === "" ? null : Number(edOwner.value)
  if (tool === "terrain") {
    ed.tiles[t.row * ed.width + t.col] = edTerrain
    ed.properties = ed.properties.filter((p) => !sameTile(p, t))
    if (PROPERTY_TYPES.includes(edTerrain as PropertyType)) ed.properties.push({ col: t.col, row: t.row, type: edTerrain as PropertyType, owner })
  } else if (tool === "unit") {
    if (owner === null) {
      edNote.textContent = "Units need a seat: choose an owner other than Neutral."
      return
    }
    ed.units = [...ed.units.filter((u) => !sameTile(u, t)), { col: t.col, row: t.row, type: edUnit.value, owner }]
  } else {
    ed.units = ed.units.filter((u) => !sameTile(u, t))
  }
  edChanged()
}

/** Saves the map, redraws it, and re-runs the engine's validation and the balance figures. */
function edChanged() {
  localStorage.setItem(EDITOR_KEY, JSON.stringify(ed))
  state = editorView(ed)
  edNote.textContent = ""
  let errors: string[]
  try {
    errors = validateMap(ed)
  } catch (e) {
    errors = [`The map cannot be read: ${(e as Error).message}`]
  }
  const list = $("#ed-errors")
  list.replaceChildren()
  for (const text of errors.length ? errors : ["Valid: ready to export and to play"]) {
    const li = document.createElement("li")
    li.textContent = text
    if (!errors.length) li.className = "ok"
    list.append(li)
  }
  for (const id of ["#ed-download", "#ed-copy", "#ed-play"]) $<HTMLButtonElement>(id).disabled = errors.length > 0
  renderStats()
  render()
}

/** Per seat: its start, Infantry walking cost to neutral properties and to the other HQs, and whether it matches Red's. */
function renderStats() {
  const box = $("#ed-stats")
  let stats: ReturnType<typeof mapStats>
  try {
    stats = mapStats(ed)
  } catch {
    box.innerHTML = `<p class="hint">Fix the map to see balance figures.</p>`
    return
  }
  const key = (s: NonNullable<(typeof stats)[number]>) =>
    // Pre-deployed units are left out: later seats get Infantry against first-turn advantage on purpose.
    JSON.stringify([s.owned, s.toNeutral.map((n) => `${n.type}${n.cost}`).sort(), s.toHq.filter((c) => c !== 0).sort()])
  const red = stats[0] ? key(stats[0]) : null
  const rows = stats.map((s, seat) => {
    if (!s) return `<tr><td>${dot(seat)}${SEAT_NAMES[seat] ?? seat}</td><td colspan="5">needs exactly one HQ</td></tr>`
    const start = (["factory", "airport", "port", "city"] as const).filter((t) => s.owned[t]).map((t) => `${s.owned[t]}${t[0].toUpperCase()}`).join(" ")
    const near = s.toNeutral.filter((n) => n.cost <= 9).length
    const first = s.toNeutral.slice(0, 4).map((n) => n.cost).join(", ")
    const hqs = s.toHq.filter((c, i) => i !== seat).map((c) => c ?? "–").join(", ")
    return `<tr><td>${dot(seat)}${SEAT_NAMES[seat]}</td><td>${start}</td><td>${s.units.length}</td><td>${near}</td><td>${first}</td><td>${hqs}</td><td>${key(s) === red ? "✓" : "✗"}</td></tr>`
  })
  box.innerHTML = `<table><tr><th>Seat</th><th>Start</th><th>Units</th><th title="Neutral properties Infantry reaches from the HQ in three turns (cost 9 or less)">≤3 turns</th><th title="Infantry move cost from the HQ to the nearest neutral properties">Nearest</th><th title="Infantry move cost to the other HQs">To HQs</th><th title="Same start and distances as Red, not counting pre-deployed units">=Red</th></tr>${rows.join("")}</table>
    <p class="hint">Costs are Infantry movement from each HQ, ignoring units (3 per turn). Later seats usually get a pre-deployed Infantry against first-turn advantage.</p>`
}

function edResize(width: number, height: number) {
  width = Math.max(8, Math.min(40, Math.round(width) || ed.width))
  height = Math.max(8, Math.min(40, Math.round(height) || ed.height))
  const tiles: string[] = []
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) tiles.push(col < ed.width && row < ed.height ? ed.tiles[row * ed.width + col] : "plains")
  const inside = (t: Tile) => t.col < width && t.row < height
  ed = { ...ed, width, height, tiles, properties: ed.properties.filter(inside), units: ed.units.filter(inside) }
  edLoad()
}

/** Fills the form from `ed` after it was replaced, then redraws. */
function edLoad() {
  $<HTMLInputElement>("#ed-name").value = ed.name
  $<HTMLSelectElement>("#ed-seats").value = String(ed.seats)
  $<HTMLInputElement>("#ed-width").value = String(ed.width)
  $<HTMLInputElement>("#ed-height").value = String(ed.height)
  const owner = edOwner.value
  edOwner.replaceChildren(new Option("Neutral", ""), ...Array.from({ length: Math.max(2, Math.min(4, ed.seats)) }, (_, i) => new Option(SEAT_NAMES[i], String(i))))
  edOwner.value = Array.from(edOwner.options).some((o) => o.value === owner) ? owner : "0"
  hover = null
  edChanged()
}

function startEditor() {
  editing = true
  document.body.classList.add("editing")
  hideHotSeatControls()
  for (const el of [$("#funds"), endTurnButton, $("#online"), $("#orders"), $("#log-column"), $("#side > p.hint")]) el.hidden = true
  const link = $<HTMLAnchorElement>("#editor-link")
  link.hidden = false
  link.textContent = "Back to the game"
  link.href = "/"
  $("#turn").textContent = "Map editor"
  document.title = "Map editor · Strategy game"
  $("#editor").hidden = false

  const palette = $("#ed-terrain")
  for (const id of Object.keys(rules.terrain)) {
    const button = document.createElement("button")
    button.type = "button"
    button.innerHTML = `<span class="swatch" style="background:${TERRAIN_COLORS[id] ?? PROPERTY_GREY}"></span>${rules.terrain[id].name}`
    button.classList.toggle("on", id === edTerrain)
    button.addEventListener("click", () => {
      edTerrain = id
      palette.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === button))
      document.querySelector<HTMLInputElement>('input[name="ed-tool"][value="terrain"]')!.checked = true
    })
    palette.append(button)
  }
  for (const id of ENABLED_UNITS) edUnit.add(new Option(`${rules.units[id].name} (${id})`, id))
  const open = $<HTMLSelectElement>("#ed-open")
  MAPS.forEach((m, i) => open.add(new Option(m.name, String(i))))
  open.addEventListener("change", () => {
    if (open.value === "") return
    ed = structuredClone(MAPS[Number(open.value)])
    open.value = ""
    edLoad()
  })
  $("#ed-import").addEventListener("change", async (ev) => {
    const file = (ev.target as HTMLInputElement).files?.[0]
    if (!file) return
    let map: MapFile | null = null
    try {
      map = asMap(JSON.parse(await file.text()))
    } catch {
      // Not JSON; reported below.
    }
    if (!map) {
      edNote.textContent = `${file.name} is not a map file: it needs width and height up to 40 and one tile id per tile.`
      return
    }
    ed = map
    edLoad()
  })
  $("#ed-name").addEventListener("input", (ev) => {
    ed.name = (ev.target as HTMLInputElement).value
    edChanged()
  })
  $("#ed-seats").addEventListener("change", (ev) => {
    ed.seats = Number((ev.target as HTMLSelectElement).value)
    edLoad()
  })
  $("#ed-resize").addEventListener("click", () => edResize(Number($<HTMLInputElement>("#ed-width").value), Number($<HTMLInputElement>("#ed-height").value)))
  $("#ed-new").addEventListener("click", () => {
    if (!confirm("Start a new blank map? The current one is replaced.")) return
    ed = blankMap(20, 16, Number($<HTMLSelectElement>("#ed-seats").value))
    edLoad()
  })
  const exported = () => formatMap({ ...ed, properties: [...ed.properties].sort((a, b) => a.row - b.row || a.col - b.col) })
  $("#ed-download").addEventListener("click", () => {
    const a = document.createElement("a")
    a.href = URL.createObjectURL(new Blob([exported()], { type: "application/json" }))
    a.download = `${ed.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "map"}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  })
  $("#ed-copy").addEventListener("click", async () => {
    await navigator.clipboard.writeText(exported())
    edNote.textContent = "Copied. Save it as a file in maps/ to make it a built-in map."
  })
  $("#ed-play").addEventListener("click", () => (location.href = "/?map=editor"))
  ed = savedMap() ?? blankMap(20, 16, 2)
  edLoad()
}
void loadIcons(SEAT_COLORS).then(render)

const matchPath = location.pathname.match(/^\/m\/([0-9a-f]{64})\/?$/)
const replayPath = location.pathname.match(/^\/r\/([0-9a-f]{64})\/?$/)
if (matchPath) {
  startOnline(matchPath[1])
} else if (replayPath) {
  hideHotSeatControls()
  $("#online").hidden = true
  $("#board").hidden = true
  $("#turn").textContent = "Loading the replay…"
  void openReplay(replayPath[1], false)
} else if (location.pathname === "/editor" || location.pathname === "/editor/") {
  startEditor()
} else {
  const custom = savedMap()
  if (custom && validateMap(custom).length === 0) hotMaps = [...MAPS, custom]
  for (const [i, map] of hotMaps.entries()) mapChoice.add(new Option(i < MAPS.length ? map.name : `${map.name} (editor)`, String(i)))
  if (new URLSearchParams(location.search).get("map") === "editor" && hotMaps.length > MAPS.length) mapChoice.value = String(MAPS.length)
  mapChoice.addEventListener("change", newMatch)
  fogChoice.addEventListener("change", newMatch)
  unitSetChoice.addEventListener("change", newMatch)
  $("#new-match").addEventListener("click", newMatch)
  setUpCreateForm()
  newMatch()
}
