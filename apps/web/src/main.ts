// The Canvas client. Two modes share the drawing and input code:
// - Hot-seat, at `/`: two players share one browser tab; this file applies commands with the engine
//   and rolls luck.
// - Online (milestone 2), at `/m/<matchId>#<seatToken>`: commands go to the server's MatchRoom, which
//   validates them, rolls luck, and sends back events and the new view; this file renders from those.
// In both, the engine owns every rule; here it only lists move ranges, targets, and damage previews.
// `state` is always what the viewing seat may see: the server's view online, and in hot-seat the
// engine's view of the full game for the active seat. Under fog, hot-seat hides the map between turns.
import type { Action, ClientMessage, Command, CreateMatchResponse, GameEvent, MatchInfo, ServerMessage, Tile } from "@game/protocol"
import {
  MAX_UNIT_ID,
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
  inBounds,
  jammed,
  neighbours,
  idRollsNeeded,
  luckRollsNeeded,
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
  vision,
  type GameState,
  type MapFile,
  type Reach,
  type Unit,
} from "@game/engine"
import coralStrait from "../../../maps/coral-strait.json"
import twinRivers from "../../../maps/twin-rivers.json"

const MAPS = [coralStrait, twinRivers] as MapFile[]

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
  | { k: "selected"; unit: Unit; reach: Map<number, Reach> }
  | { k: "actions"; unit: Unit; path: Tile[] }
  | { k: "target"; unit: Unit; path: Tile[]; targets: Unit[] }
  /** Choosing where to drop `cargo`; `drops` are the drops already chosen for this Unload. */
  | { k: "drop"; unit: Unit; path: Tile[]; drops: Drop[]; cargo: Unit; tiles: Tile[] }
  | { k: "build"; at: Tile }

type Drop = { unit: number; to: Tile }

/** Hot-seat only: the whole game, which `state` shows through the active seat's eyes. */
let full: GameState = createGame(MAPS[0])
let state: GameState = full
/** Hot-seat under fog: each seat's own log lines, as the server would send them online. */
let seatLogs: string[][] = []
/** Hot-seat under fog: the map is hidden until the player whose turn it is clicks to show it. */
let handover = false
let mode: Mode = { k: "idle" }
let hover: Tile | null = null

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const canvas = $<HTMLCanvasElement>("#map")
const ctx = canvas.getContext("2d")!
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

const SIZE = 28
const PAD = 12
const HEX_W = Math.sqrt(3) * SIZE
const X0 = PAD + HEX_W / 2
const Y0 = PAD + SIZE
let cssWidth = 0
let cssHeight = 0

/** Fits the canvas to the current map; online, the map is known only once the server's view arrives. */
function sizeCanvas() {
  const width = Math.ceil(PAD * 2 + HEX_W * (state.width + 0.5))
  const height = Math.ceil(PAD * 2 + SIZE * 2 + SIZE * 1.5 * (state.height - 1))
  if (width === cssWidth && height === cssHeight) return
  cssWidth = width
  cssHeight = height
  const dpr = window.devicePixelRatio || 1
  canvas.width = cssWidth * dpr
  canvas.height = cssHeight * dpr
  canvas.style.width = `${cssWidth}px`
  canvas.style.height = `${cssHeight}px`
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}

/** The seat whose eyes the map shows: this tab's seat online, the active player in hot-seat. */
function viewer(): number {
  return online?.seat ?? state.activeSeat
}

/** The unit on a tile as the viewer sees it: enemy submerged Submarines are hidden unless adjacent to one of theirs. */
function visibleUnitAt(t: Tile): Unit | undefined {
  const unit = unitAt(state, t)
  return unit && unitVisible(state, viewer(), unit) ? unit : undefined
}

const key = (t: Tile) => t.row * state.width + t.col

function centre(t: Tile) {
  const p = tileToPixel(t, SIZE)
  return { x: p.x + X0, y: p.y + Y0 }
}

function tileFromEvent(ev: MouseEvent): Tile | null {
  const r = canvas.getBoundingClientRect()
  const t = pixelToTile(ev.clientX - r.left - X0, ev.clientY - r.top - Y0, SIZE)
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
    if (property.capture < 20) {
      ctx.font = "bold 11px system-ui"
      ctx.textAlign = "center"
      ctx.fillStyle = "#fff"
      ctx.strokeStyle = "#000"
      ctx.lineWidth = 3
      ctx.strokeText(String(property.capture), x, y + SIZE * 0.75)
      ctx.fillText(String(property.capture), x, y + SIZE * 0.75)
    }
  }
  hexPath(t)
  ctx.strokeStyle = "rgb(0 0 0 / 25%)"
  ctx.lineWidth = 1
  ctx.stroke()
}

function drawUnit(unit: Unit, at: Tile) {
  const { x, y } = centre(at)
  const r = SIZE * 0.58
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.globalAlpha = unit.submerged ? 0.55 : 1
  ctx.fillStyle = SEAT_COLORS[unit.owner]
  ctx.fill()
  ctx.globalAlpha = 1
  ctx.lineWidth = 2
  ctx.strokeStyle = "#111"
  ctx.setLineDash(unit.submerged ? [4, 3] : [])
  ctx.stroke()
  ctx.setLineDash([])
  ctx.font = "bold 11px system-ui"
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillStyle = "#fff"
  ctx.fillText(unit.type, x, y)
  if (!unit.ready && unit.owner === state.activeSeat) {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = "rgb(0 0 0 / 45%)"
    ctx.fill()
  }
  const hp = shownHp(unit.hp)
  if (hp < 10) {
    ctx.fillStyle = "#111"
    ctx.fillRect(x + r - 8, y + r - 10, 13, 13)
    ctx.fillStyle = "#fff"
    ctx.fillText(String(hp), x + r - 1.5, y + r - 3)
  }
  // Top-left badge: cargo count on transports. Bottom-left: low fuel (F) or ammo (A), as in the source games.
  const cargo = cargoOf(unit).length
  if (cargo > 0) {
    ctx.fillStyle = "#f0e6c0"
    ctx.fillRect(x - r - 5, y - r - 3, 13, 13)
    ctx.fillStyle = "#111"
    ctx.fillText(String(cargo), x - r + 1.5, y - r + 4)
  }
  const type = unitType(unit)
  const lowFuel = unit.fuel <= Math.max(type.fuel / 5, type.fuelPerDay * 2)
  const lowAmmo = unit.ammo !== null && type.ammo !== null && unit.ammo <= Math.floor(type.ammo / 3)
  if (lowFuel || lowAmmo) {
    ctx.fillStyle = "#e0b020"
    ctx.fillRect(x - r - 5, y + r - 10, 13, 13)
    ctx.fillStyle = "#111"
    ctx.fillText(lowFuel ? "F" : "A", x - r + 1.5, y + r - 3)
  }
  ctx.textBaseline = "alphabetic"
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
  sizeCanvas()
  ctx.clearRect(0, 0, cssWidth, cssHeight)
  for (const t of allTiles()) drawTerrain(t)
  if (state.settings.fog) {
    // Fogged tiles: outside the viewer's vision, or Woods and Reef none of its units is next to.
    const sight = vision(state, viewer())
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

  const moving = mode.k === "actions" || mode.k === "target" || mode.k === "drop" ? mode : null
  for (const unit of state.units) {
    if (moving && unit.id === moving.unit.id) continue
    if (!unitVisible(state, viewer(), unit)) continue
    drawUnit(unit, unit)
  }
  if (moving) drawUnit(moving.unit, moving.path[moving.path.length - 1])
  if (mode.k === "drop") {
    ctx.globalAlpha = 0.6
    for (const d of mode.drops) drawUnit(findUnit(state, d.unit)!, d.to)
    ctx.globalAlpha = 1
  }

  if (hover) {
    hexPath(hover, 1)
    ctx.strokeStyle = "#fff"
    ctx.lineWidth = 2
    ctx.stroke()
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
  const mine = online?.seat === seat
  const whose = mine ? "Your turn" : `${SEAT_NAMES[seat]}'s turn`
  const fog = state.settings.fog ? ` · <span class="fog" title="Fog of war: you see only what your units and properties see">Fog</span>` : ""
  $("#turn").innerHTML = state.winner === null ? `${dot(seat)}Day ${state.day} · ${whose}${fog}` : `${dot(state.winner)}${SEAT_NAMES[state.winner]} wins`
  $("#funds").innerHTML = state.players
    .map((p, i) => {
      const you = online?.seat === i ? " (you)" : ""
      const misses = online?.match?.misses[i] ? ` · missed ${online.match.misses[i]}` : ""
      const funds = p.funds === null ? `<span title="Hidden by fog of war">?</span>` : money(p.funds)
      const doctrine = state.settings.doctrines ? ` <span class="fog" title="Doctrine: decides which units this seat can build">${rules.doctrines[state.settings.doctrines[i]].name}</span>` : ""
      return `<span style="opacity:${p.alive ? 1 : 0.4}">${dot(i)}${SEAT_NAMES[i]}${you}${doctrine}: ${funds}${misses}</span>`
    })
    .join("")
  endTurnButton.disabled = !canAct()
  resignButton.disabled = !canAct()
  if (online) {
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
  document.title = over ? "Strategy game" : mine ? "Your turn · Strategy game" : `${SEAT_NAMES[state.activeSeat]}'s turn · Strategy game`
  const clock = $("#clock")
  const deadline = online?.match?.deadline ?? null
  if (!online || deadline === null || over) {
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

function renderInfo() {
  const tile = hover ?? (mode.k === "selected" || mode.k === "inspect" ? mode.unit : null)
  const info = $("#info")
  if (!tile) {
    info.innerHTML = `<h2>Info</h2><p class="hint">Point at a tile to see its terrain and unit.</p>`
    return
  }
  const terrain = terrainAt(state, tile)
  const property = propertyAt(state, tile)
  let html = `<h2>${terrain.name} (${tile.col},${tile.row})</h2><dl><dt>Defense</dt><dd>${"★".repeat(terrain.defense) || "none"}</dd>`
  if (property) {
    html += `<dt>Owner</dt><dd>${property.owner === null ? "Neutral" : dot(property.owner) + SEAT_NAMES[property.owner]}</dd>`
    html += `<dt>Capture</dt><dd>${property.capture} / 20</dd>`
  }
  html += "</dl>"
  const unit = visibleUnitAt(tile)
  if (unit) {
    const type = unitType(unit)
    const cargo = cargoOf(unit)
    html += `<h2>${dot(unit.owner)}${type.name}</h2><dl>
      <dt>HP</dt><dd>${shownHp(unit.hp)} (${unit.hp} / 100)</dd>
      <dt>Move</dt><dd>${type.move} (${type.moveType})</dd>
      <dt>Range</dt><dd>${type.range ? (type.range[0] === type.range[1] ? type.range[0] : type.range.join("–")) : "unarmed"}</dd>
      <dt>Vision</dt><dd>${type.vision}</dd>
      <dt>Ammo</dt><dd>${!type.range ? "–" : type.oneWay ? "itself" : unit.ammo === null ? "∞" : `${unit.ammo} / ${type.ammo}`}</dd>
      <dt>Fuel</dt><dd>${unit.fuel} / ${type.fuel}${type.fuelPerDay ? ` (−${unit.submerged ? type.fuelPerDayHidden : type.fuelPerDay}/day)` : ""}</dd>
      ${type.cargo ? `<dt>Cargo</dt><dd>${cargo.length ? cargo.map((c) => `${unitType(c).name} (${shownHp(c.hp)})`).join(", ") : "empty"} · ${cargo.length}/${type.cargo.capacity}</dd>` : ""}
      ${special(type) ? `<dt>Special</dt><dd>${special(type)}</dd>` : ""}
      ${unit.submerged !== undefined ? `<dt>Depth</dt><dd>${unit.submerged ? "Submerged" : "Surfaced"}</dd>` : ""}
      <dt>Status</dt><dd>${unit.owner !== state.activeSeat ? "Waiting" : unit.ready ? "Ready" : "Done"}</dd>
    </dl>`
  }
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
  tooltip.style.left = `${Math.max(0, Math.min(x - tooltip.offsetWidth / 2, cssWidth - tooltip.offsetWidth))}px`
  tooltip.style.top = `${Math.max(0, y - SIZE - tooltip.offsetHeight - 4)}px`
}

function render() {
  draw()
  renderHeader()
  renderInfo()
  renderTooltip()
}

interface MenuItem {
  label: string
  detail?: string
  disabled?: boolean
  run: () => void
}

function showMenu(at: Tile, items: MenuItem[]) {
  menu.replaceChildren()
  for (const item of [...items, { label: "Cancel", run: back }]) {
    const button = document.createElement("button")
    button.innerHTML = `<span>${item.label}</span><span>${item.detail ?? ""}</span>`
    button.disabled = item.disabled ?? false
    button.addEventListener("click", () => item.run())
    menu.append(button)
  }
  menu.hidden = false
  const { x, y } = centre(at)
  const left = x + SIZE + menu.offsetWidth > cssWidth ? x - SIZE - menu.offsetWidth : x + SIZE
  menu.style.left = `${Math.max(0, left)}px`
  menu.style.top = `${Math.max(0, Math.min(y - SIZE, cssHeight - menu.offsetHeight))}px`
}

function hideMenu() {
  menu.hidden = true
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
      return `${SEAT_NAMES[e.seat]} is eliminated: ${e.reason === "hq" ? "HQ captured" : e.reason === "resign" ? "resigned or forfeited" : "no units left"}`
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
    hideMenu()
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
  full = result.state
  state = playerView(full, full.activeSeat)
  mode = { k: "idle" }
  hideMenu()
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
  const shown = state
  state = playerView(full, seat)
  try {
    return describe(e, playerView(before, seat))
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

function selectAt(t: Tile) {
  hideMenu()
  const unit = visibleUnitAt(t)
  if (unit) {
    const reach = reachable(state, unit)
    mode = unit.owner === state.activeSeat && unit.ready && canAct() ? { k: "selected", unit, reach } : { k: "inspect", unit, reach }
    return
  }
  const property = propertyAt(state, t)
  if (property && property.owner === state.activeSeat && ["factory", "airport", "port"].includes(property.type) && canAct()) {
    openBuild(t)
    return
  }
  mode = { k: "idle" }
}

function openActions(unit: Unit, path: Tile[]) {
  const ok = (action: Action) => validate(state, state.activeSeat, { c: "order", unit: unit.id, path, action }) === null
  const end = path[path.length - 1]
  const targets = attackTargets(state, unit, end, path.length > 1).filter((t) =>
    ok({ a: "attack", target: { col: t.col, row: t.row } }),
  )
  const items: MenuItem[] = []
  if (targets.length > 0) {
    items.push({
      label: "Attack",
      run: () => {
        mode = { k: "target", unit, path, targets }
        hideMenu()
        render()
      },
    })
  }
  if (ok({ a: "capture" })) items.push({ label: "Capture", run: () => order(unit, path, { a: "capture" }) })
  if (ok({ a: "load" })) items.push({ label: "Load", run: () => order(unit, path, { a: "load" }) })
  if (ok({ a: "join" })) items.push({ label: "Join", run: () => order(unit, path, { a: "join" }) })
  if (cargoOf(unit).some((c) => dropTiles(unit, path, [], c).length > 0)) items.push({ label: "Unload", run: () => openUnload(unit, path, []) })
  if (ok({ a: "supply" })) items.push({ label: "Supply", run: () => order(unit, path, { a: "supply" }) })
  if (ok({ a: "dive" })) items.push({ label: "Dive", run: () => order(unit, path, { a: "dive" }) })
  if (ok({ a: "surface" })) items.push({ label: "Surface", run: () => order(unit, path, { a: "surface" }) })
  if (ok({ a: "wait" })) items.push({ label: "Wait", run: () => order(unit, path, { a: "wait" }) })
  mode = { k: "actions", unit, path }
  showMenu(end, items)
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
      disabled: tiles.length === 0,
      run: () => {
        mode = { k: "drop", unit, path, drops, cargo, tiles }
        hideMenu()
        render()
      },
    }
  })
  if (drops.length > 0) items.push({ label: "Done", run: () => order(unit, path, { a: "unload", drops }) })
  mode = { k: "actions", unit, path }
  showMenu(path[path.length - 1], items)
  render()
}

function openBuild(at: Tile) {
  const seat = state.activeSeat
  const builds = propertyAt(state, at)!.type
  const items = buildableUnits(state, seat).filter((id) => rules.units[id].builtAt === builds).map((id) => ({
    label: rules.units[id].name,
    detail: money(rules.units[id].cost),
    disabled: validate(state, seat, { c: "build", at, type: id }) !== null,
    run: () => run({ c: "build", at, type: id }),
  }))
  mode = { k: "build", at }
  showMenu(at, items)
}

/** Steps back one stage: target or drop → actions → selected → nothing. */
function back() {
  hideMenu()
  if (mode.k === "target" || mode.k === "drop") {
    openActions(mode.unit, mode.path)
  } else if (mode.k === "actions") {
    mode = { k: "selected", unit: mode.unit, reach: reachable(state, mode.unit) }
  } else {
    mode = { k: "idle" }
  }
  render()
}

canvas.addEventListener("click", (ev) => {
  const t = tileFromEvent(ev)
  if (!t || state.winner !== null || online?.waiting) return
  switch (mode.k) {
    case "idle":
    case "inspect":
    case "build":
      selectAt(t)
      break
    case "selected":
      if (mode.reach.has(key(t)) && canEndOn(state, mode.unit, t)) openActions(mode.unit, pathTo(state, mode.reach, t)!)
      else selectAt(t)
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
  render()
})

canvas.addEventListener("mouseleave", () => {
  hover = null
  render()
})

canvas.addEventListener("contextmenu", (ev) => {
  ev.preventDefault()
  back()
})

document.addEventListener("keydown", (ev) => {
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
  overlay.innerHTML = `<div><h1 style="color:${SEAT_COLORS[winner]}">${SEAT_NAMES[winner]} wins</h1><p>on day ${state.day}${how}.</p><button>${online ? "View the map" : "New match"}</button></div>`
  overlay.hidden = false
  overlay.querySelector("button")!.addEventListener("click", () => {
    overlay.hidden = true
    if (!online) newMatch()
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
  const map = MAPS[Number(mapChoice.value)]
  doctrineChoice.hidden = unitSetChoice.value !== "doctrines"
  doctrineFields(doctrineChoice, map.seats, newMatch)
  full = createGame(map, { fog: fogChoice.checked, ...unitSetSettings(unitSetChoice.value, doctrineChoice) })
  state = playerView(full, full.activeSeat)
  seatLogs = full.players.map(() => [])
  handover = false
  handoverPanel.hidden = true
  sizeCanvas()
  mode = { k: "idle" }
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

/** Whether this tab may give orders now: always in hot-seat; online, only on its own seat's turn. */
function canAct(): boolean {
  if (state.winner !== null) return false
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
      const first = o.seat === null
      o.seat = msg.seat
      o.seq = msg.seq ?? -1
      o.retries = 0
      setMatch(msg.match)
      state = msg.view
      mode = { k: "idle" }
      hideMenu()
      $("#board").hidden = false
      addLog(first ? `Joined as ${SEAT_NAMES[msg.seat]}` : "Reconnected")
      if (first && state.winner === null) showBanner(`You are ${SEAT_NAMES[msg.seat]}`, SEAT_COLORS[msg.seat])
      if (state.winner !== null) showGameOver([])
      break
    }
    case "events": {
      const before = state
      o.seq = msg.seq ?? -1
      o.waiting = false
      setMatch(msg.match)
      state = msg.view
      mode = { k: "idle" }
      hideMenu()
      for (const e of msg.events) {
        const text = describe(e, before)
        if (text) addLog(text)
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

const matchPath = location.pathname.match(/^\/m\/([0-9a-f]{64})\/?$/)
if (matchPath) {
  startOnline(matchPath[1])
} else {
  for (const [i, map] of MAPS.entries()) mapChoice.add(new Option(map.name, String(i)))
  mapChoice.addEventListener("change", newMatch)
  fogChoice.addEventListener("change", newMatch)
  unitSetChoice.addEventListener("change", newMatch)
  $("#new-match").addEventListener("click", newMatch)
  setUpCreateForm()
  newMatch()
}
