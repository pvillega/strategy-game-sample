// Hot-seat client for milestone 1: two players share one browser tab and take turns.
// The engine owns every rule; this file draws the state, turns clicks into commands, and rolls luck.
import type { Action, Command, GameEvent, Tile } from "@game/protocol"
import {
  ENABLED_UNITS,
  apply,
  attackTargets,
  canEndOn,
  createGame,
  damagePreview,
  distance,
  inBounds,
  luckRollsNeeded,
  pathTo,
  pixelToTile,
  propertyAt,
  reachable,
  rules,
  sameTile,
  shownHp,
  terrainAt,
  tileToPixel,
  unitAt,
  unitType,
  validate,
  type GameState,
  type MapFile,
  type Reach,
  type Unit,
} from "@game/engine"
import twinRivers from "../../../maps/twin-rivers.json"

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
  | { k: "build"; at: Tile }

let state: GameState = createGame(twinRivers as MapFile)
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

// ---- Geometry ----

const SIZE = 28
const PAD = 12
const HEX_W = Math.sqrt(3) * SIZE
const X0 = PAD + HEX_W / 2
const Y0 = PAD + SIZE
const cssWidth = Math.ceil(PAD * 2 + HEX_W * (state.width + 0.5))
const cssHeight = Math.ceil(PAD * 2 + SIZE * 2 + SIZE * 1.5 * (state.height - 1))
const dpr = window.devicePixelRatio || 1
canvas.width = cssWidth * dpr
canvas.height = cssHeight * dpr
canvas.style.width = `${cssWidth}px`
canvas.style.height = `${cssHeight}px`
ctx.scale(dpr, dpr)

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
  ctx.fillStyle = SEAT_COLORS[unit.owner]
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = "#111"
  ctx.stroke()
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
  ctx.clearRect(0, 0, cssWidth, cssHeight)
  for (const t of allTiles()) drawTerrain(t)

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
  } else if (mode.k === "actions" || mode.k === "target") {
    drawPath(mode.path)
    if (mode.k === "target") for (const t of mode.targets) fillHex(t, "rgb(230 50 50 / 50%)", 1)
  } else if (mode.k === "build") {
    fillHex(mode.at, "rgb(255 255 255 / 35%)", 1)
  }

  const moving = mode.k === "actions" || mode.k === "target" ? mode : null
  for (const unit of state.units) {
    if (moving && unit.id === moving.unit.id) continue
    drawUnit(unit, unit)
  }
  if (moving) drawUnit(moving.unit, moving.path[moving.path.length - 1])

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
  const seat = state.activeSeat
  $("#turn").innerHTML = state.winner === null ? `${dot(seat)}Day ${state.day} · ${SEAT_NAMES[seat]}'s turn` : `${dot(state.winner)}${SEAT_NAMES[state.winner]} wins`
  $("#funds").innerHTML = state.players
    .map((p, i) => `<span style="opacity:${p.alive ? 1 : 0.4}">${dot(i)}${SEAT_NAMES[i]}: ${money(p.funds)}</span>`)
    .join("")
  endTurnButton.disabled = state.winner !== null
  document.title = state.winner === null ? `${SEAT_NAMES[seat]}'s turn · Strategy game` : "Strategy game"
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
  const unit = unitAt(state, tile)
  if (unit) {
    const type = unitType(unit)
    html += `<h2>${dot(unit.owner)}${type.name}</h2><dl>
      <dt>HP</dt><dd>${shownHp(unit.hp)} (${unit.hp} / 100)</dd>
      <dt>Move</dt><dd>${type.move} (${type.moveType})</dd>
      <dt>Range</dt><dd>${type.range ? (type.range[0] === type.range[1] ? type.range[0] : type.range.join("–")) : "unarmed"}</dd>
      <dt>Vision</dt><dd>${type.vision}</dd>
      <dt>Ammo</dt><dd>${unit.ammo === null ? "∞" : `${unit.ammo} / ${type.ammo}`}</dd>
      <dt>Fuel</dt><dd>${unit.fuel} / ${type.fuel}</dd>
      <dt>Status</dt><dd>${unit.owner !== state.activeSeat ? "Waiting" : unit.ready ? "Ready" : "Done"}</dd>
    </dl>`
  }
  info.innerHTML = html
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
  tooltip.innerHTML = `Damage: ${range(preview.min, preview.max)} HP of ${target.hp}<br>${counter}`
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

/** A luck roll from 0 to 9, each equally likely. */
function rollLuck(): number {
  const byte = new Uint8Array(1)
  do crypto.getRandomValues(byte)
  while (byte[0] >= 250)
  return byte[0] % 10
}

function describe(e: GameEvent, before: GameState): string | null {
  const unit = (id: number) => state.units.find((u) => u.id === id) ?? before.units.find((u) => u.id === id)!
  const name = (id: number) => `${SEAT_NAMES[unit(id).owner]} ${rules.units[unit(id).type].name}`
  switch (e.e) {
    case "moved":
      return null
    case "attacked":
      return `${name(e.attacker)} ${e.counter ? "counterattacks" : "attacks"} ${name(e.defender)}: ${e.damage} damage, ${e.hp} HP left`
    case "destroyed":
      return `${name(e.unit)} destroyed`
    case "captureProgress":
      return `Capturing (${e.at.col},${e.at.row}): ${e.points} points left`
    case "captured":
      return `${SEAT_NAMES[e.seat]} captures the ${propertyAt(before, e.at)!.type.toUpperCase()} at (${e.at.col},${e.at.row})`
    case "joined":
      return `${name(e.unit)} joins up: ${e.hp} HP${e.refund ? `, ${money(e.refund)} refunded` : ""}`
    case "built":
      return `${name(e.unit)} built for ${money(e.cost)}`
    case "repaired":
      return `${name(e.unit)} repaired to ${e.hp} HP for ${money(e.cost)}`
    case "turnStarted":
      return `Day ${e.day}: ${SEAT_NAMES[e.seat]}'s turn, income ${money(e.income)}`
    case "eliminated":
      return `${SEAT_NAMES[e.seat]} is eliminated: ${e.reason === "hq" ? "HQ captured" : "no units left"}`
    case "matchOver":
      return `${SEAT_NAMES[e.winner]} wins the match`
  }
}

function run(command: Command) {
  const rolls = Array.from({ length: luckRollsNeeded(command) }, rollLuck)
  const before = state
  const result = apply(state, command, rolls)
  state = result.state
  mode = { k: "idle" }
  hideMenu()
  for (const e of result.events) {
    const text = describe(e, before)
    if (text) addLog(text)
    if (e.e === "turnStarted") showBanner(`Day ${e.day} · ${SEAT_NAMES[e.seat]}'s turn`, SEAT_COLORS[e.seat])
  }
  if (state.winner !== null) showGameOver(result.events)
  render()
}

function order(unit: Unit, path: Tile[], action: Action) {
  run({ c: "order", unit: unit.id, path, action })
}

// ---- Input ----

function selectAt(t: Tile) {
  hideMenu()
  const unit = unitAt(state, t)
  if (unit) {
    const reach = reachable(state, unit)
    mode = unit.owner === state.activeSeat && unit.ready ? { k: "selected", unit, reach } : { k: "inspect", unit, reach }
    return
  }
  const property = propertyAt(state, t)
  if (property && property.owner === state.activeSeat && property.type === "factory") {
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
  if (ok({ a: "join" })) items.push({ label: "Join", run: () => order(unit, path, { a: "join" }) })
  if (ok({ a: "wait" })) items.push({ label: "Wait", run: () => order(unit, path, { a: "wait" }) })
  mode = { k: "actions", unit, path }
  showMenu(end, items)
}

function openBuild(at: Tile) {
  const seat = state.activeSeat
  const items = ENABLED_UNITS.filter((id) => rules.units[id].builtAt === "factory").map((id) => ({
    label: rules.units[id].name,
    detail: money(rules.units[id].cost),
    disabled: validate(state, seat, { c: "build", at, type: id }) !== null,
    run: () => run({ c: "build", at, type: id }),
  }))
  mode = { k: "build", at }
  showMenu(at, items)
}

/** Steps back one stage: target → actions → selected → nothing. */
function back() {
  hideMenu()
  if (mode.k === "target") {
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
  if (!t || state.winner !== null) return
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
  if (ev.key === "Escape") back()
})

endTurnButton.addEventListener("click", () => run({ c: "endTurn" }))

function showGameOver(events: GameEvent[]) {
  const winner = state.winner!
  const elimination = events.find((e) => e.e === "eliminated")
  const how = elimination?.e === "eliminated" && elimination.reason === "hq" ? "by capturing the enemy HQ" : "by destroying every enemy unit"
  const overlay = $("#game-over")
  overlay.innerHTML = `<div><h1 style="color:${SEAT_COLORS[winner]}">${SEAT_NAMES[winner]} wins</h1><p>on day ${state.day}, ${how}.</p><button>New match</button></div>`
  overlay.hidden = false
  overlay.querySelector("button")!.addEventListener("click", () => {
    overlay.hidden = true
    newMatch()
  })
}

function newMatch() {
  state = createGame(twinRivers as MapFile)
  mode = { k: "idle" }
  logList.replaceChildren()
  addLog(`Day 1: ${SEAT_NAMES[0]}'s turn, income ${money(state.players[0].funds)}`)
  showBanner(`Day 1 · ${SEAT_NAMES[0]}'s turn`, SEAT_COLORS[0])
  render()
}

newMatch()
