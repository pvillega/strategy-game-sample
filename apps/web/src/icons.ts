// Pixel-art icons: the units and buildings, in the panels and on the map, and the orders, in the menus.
// `assets/units.png` and `assets/buildings.png` are each one row of CELL x CELL cells, in the order of
// UNITS and BUILDINGS, drawn in three exact team tones (TEAM) plus greys. Each seat gets a copy of both
// sheets with those tones swapped for its colour, and buildings nobody owns get a grey one.
// `assets/actions.png` is one row of ORDER_CELL cells in the order of ORDERS.
import buildingSheetUrl from "./assets/buildings.png"
import unitSheetUrl from "./assets/units.png"

const CELL = 40
const UNITS = ["INF", "BZK", "SCT", "SUP", "LTK", "HTK", "ART", "RKT", "FLK", "SAM", "THL", "GUN", "FTR", "BMR", "LSH", "CRU", "SUB", "BSH", "RDR", "BDR", "DTM", "NDR", "JAM"]
const BUILDINGS = ["hq", "city", "factory", "airport", "port"]
/** The sheets' team tones: highlight, body, shade. */
const TEAM = [0xf08078, 0xd9534f, 0x962e2c]
/** What stands in for a seat's colour on a building nobody owns. */
const NEUTRAL = "#858b93"

const ORDER_CELL = 24
const ORDERS = ["move", "attack", "capture", "load", "unload", "join", "supply", "dive", "surface", "wait", "cancel", "back", "done", "build", "endTurn"] as const
export type OrderIcon = (typeof ORDERS)[number]

// The map draws sprites at any scale. Its sheets are enlarged MAP_ZOOM times with hard pixel edges, so
// that the canvas can smooth them down to the size it needs and every art pixel stays the same width.
const MAP_ZOOM = 4
/** Map units per art pixel. Units are a little over 1, so the widest nearly fill a hex; buildings are 1, so their corners stay inside it. */
const UNIT_SCALE = 1.15
const BUILDING_SCALE = 1

/** The map's sheets in one colour. */
interface MapSheets {
  units: HTMLCanvasElement
  /** Darkened, for units that have used their turn. */
  unitsDone: HTMLCanvasElement
  buildings: HTMLCanvasElement
}
/** By seat; empty until loadIcons resolves. */
let seatSheets: MapSheets[] = []
let neutralBuildings: HTMLCanvasElement | null = null

type Rgb = [number, number, number]

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as Rgb

function parseHex(color: string): Rgb {
  const n = parseInt(color.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

export async function loadPixels(url: string): Promise<ImageData> {
  const image = new Image()
  image.src = url
  await image.decode()
  const canvas = document.createElement("canvas")
  canvas.width = image.width
  canvas.height = image.height
  const ctx = canvas.getContext("2d")!
  ctx.drawImage(image, 0, 0)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

/** A copy of a sheet with its team tones swapped for those of `color`. */
function recolour(sheet: ImageData, color: string): ImageData {
  const body = parseHex(color)
  const tones = [mix(body, [255, 255, 255], 0.3), body, mix(body, [0, 0, 0], 0.35)]
  const copy = new ImageData(new Uint8ClampedArray(sheet.data), sheet.width, sheet.height)
  for (let i = 0; i < copy.data.length; i += 4) {
    const tone = TEAM.indexOf((copy.data[i] << 16) | (copy.data[i + 1] << 8) | copy.data[i + 2])
    if (tone !== -1) copy.data.set(tones[tone], i)
  }
  return copy
}

function darken(sheet: ImageData): ImageData {
  const copy = new ImageData(new Uint8ClampedArray(sheet.data), sheet.width, sheet.height)
  for (let i = 0; i < copy.data.length; i += 4) copy.data.set(mix([copy.data[i], copy.data[i + 1], copy.data[i + 2]], [40, 44, 48], 0.55), i)
  return copy
}

/** A canvas holding `pixels`, each enlarged to `zoom` x `zoom` hard-edged pixels. */
export function toCanvas(pixels: ImageData, zoom = 1): HTMLCanvasElement {
  const small = document.createElement("canvas")
  small.width = pixels.width
  small.height = pixels.height
  small.getContext("2d")!.putImageData(pixels, 0, 0)
  if (zoom === 1) return small
  const big = document.createElement("canvas")
  big.width = pixels.width * zoom
  big.height = pixels.height * zoom
  const ctx = big.getContext("2d")!
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(small, 0, 0, big.width, big.height)
  return big
}

/** Loads the unit and building sheets and makes each colour's copies of them. Their icons are blank until it resolves. */
export async function loadIcons(seatColors: string[]): Promise<void> {
  const [units, buildings] = await Promise.all([loadPixels(unitSheetUrl), loadPixels(buildingSheetUrl)])
  // The panels' copies: one CSS rule per sheet, which the `.sprite` elements pick up by their `data-sheet`.
  const rules: string[] = []
  const publish = (name: string, pixels: ImageData) => {
    rules.push(`.sprite[data-sheet="${name}"] { background-image: url(${toCanvas(pixels).toDataURL()}); }`)
    return pixels
  }
  seatSheets = seatColors.map((color, seat) => {
    const seatUnits = publish(`units-${seat}`, recolour(units, color))
    return {
      units: toCanvas(seatUnits, MAP_ZOOM),
      unitsDone: toCanvas(darken(seatUnits), MAP_ZOOM),
      buildings: toCanvas(publish(`buildings-${seat}`, recolour(buildings, color)), MAP_ZOOM),
    }
  })
  neutralBuildings = toCanvas(publish("buildings-neutral", recolour(buildings, NEUTRAL)), MAP_ZOOM)
  const style = document.createElement("style")
  style.textContent = rules.join("\n")
  document.head.append(style)
}

/** HTML for cell `index` of a sheet of `count` cells, `zoom` screen pixels per art pixel. */
function sprite(sheet: string, index: number, count: number, zoom: number): string {
  const size = CELL * zoom
  const style = `width:${size}px;height:${size}px;background-size:${count * size}px ${size}px;background-position:${-index * size}px 0`
  return `<span class="sprite" data-sheet="${sheet}" style="${style}"></span>`
}

/** HTML for a unit's icon in a seat's colour. */
export function unitIcon(type: string, seat: number, zoom = 1): string {
  return sprite(`units-${seat}`, UNITS.indexOf(type), UNITS.length, zoom)
}

/** HTML for a building's icon in its owner's colour, or grey when nobody owns it. */
export function buildingIcon(type: string, owner: number | null, zoom = 1): string {
  return sprite(`buildings-${owner ?? "neutral"}`, BUILDINGS.indexOf(type), BUILDINGS.length, zoom)
}

/** HTML for an order's icon. */
export function orderIcon(icon: OrderIcon): string {
  return `<span class="icon" style="background-position:${-ORDERS.indexOf(icon) * ORDER_CELL}px 0"></span>`
}

/** Draws cell `index` of one of the map's sheets, centred on the context's origin, `scale` map units per art pixel. */
function drawCell(ctx: CanvasRenderingContext2D, sheet: HTMLCanvasElement, index: number, scale: number) {
  const cell = CELL * MAP_ZOOM
  const size = CELL * scale
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(sheet, index * cell, 0, cell, cell, -size / 2, -size / 2, size, size)
}

/** Draws a unit's icon on the map, its cell centred on (x, y). */
export function drawUnitIcon(ctx: CanvasRenderingContext2D, type: string, seat: number, x: number, y: number, look: { faceLeft: boolean; done: boolean }) {
  const sheets = seatSheets[seat]
  if (!sheets) return
  ctx.save()
  ctx.translate(x, y)
  if (look.faceLeft) ctx.scale(-1, 1)
  // A pale rim, so that a unit stands out from terrain and buildings of its own colour. Shadows ignore the context's scale.
  ctx.shadowColor = "rgb(255 255 255 / 80%)"
  ctx.shadowBlur = 2.5 * ctx.getTransform().a
  drawCell(ctx, look.done ? sheets.unitsDone : sheets.units, UNITS.indexOf(type), UNIT_SCALE)
  ctx.restore()
}

/** Draws a building's icon on the map, its cell centred on (x, y). */
export function drawBuildingIcon(ctx: CanvasRenderingContext2D, type: string, owner: number | null, x: number, y: number) {
  const sheet = owner === null ? neutralBuildings : seatSheets[owner]?.buildings
  if (!sheet) return
  ctx.save()
  ctx.translate(x, y)
  drawCell(ctx, sheet, BUILDINGS.indexOf(type), BUILDING_SCALE)
  ctx.restore()
}
