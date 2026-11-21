// Pixel-art icons: the units, in the panels and on the map, and the orders, in the menus.
// `assets/units.png` is one row of UNIT_CELL x UNIT_CELL cells in the order of UNITS, drawn in three
// exact team tones (TEAM) plus greys. Each seat gets a copy of the sheet with those tones swapped for
// its colour. `assets/actions.png` is one row of ORDER_CELL cells in the order of ORDERS.
import unitSheetUrl from "./assets/units.png"

const UNIT_CELL = 40
const UNITS = ["INF", "BZK", "SCT", "SUP", "LTK", "HTK", "ART", "RKT", "FLK", "SAM", "THL", "GUN", "FTR", "BMR", "LSH", "CRU", "SUB", "BSH", "RDR", "BDR", "DTM", "NDR", "JAM"]
/** The unit sheet's team tones: highlight, body, shade. */
const TEAM = [0xf08078, 0xd9534f, 0x962e2c]

const ORDER_CELL = 24
const ORDERS = ["move", "attack", "capture", "load", "unload", "join", "supply", "dive", "surface", "wait", "cancel", "back", "done", "build", "endTurn"] as const
export type OrderIcon = (typeof ORDERS)[number]

// The map draws units at any scale. Its sheets are enlarged MAP_ZOOM times with hard pixel edges, so
// that the canvas can smooth them down to the size it needs and every art pixel stays the same width.
const MAP_ZOOM = 4
/** Map units per art pixel: a little over 1, so the widest units nearly fill a hex. */
const MAP_SCALE = 1.15
/** Per seat: the map's sheet, and a darkened one for units that have used their turn. */
let mapSheets: { ready: HTMLCanvasElement; done: HTMLCanvasElement }[] = []

type Rgb = [number, number, number]

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as Rgb

function parseHex(color: string): Rgb {
  const n = parseInt(color.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

function toCanvas(pixels: ImageData, zoom = 1): HTMLCanvasElement {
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

/** Loads the unit sheet and makes each seat's copies of it. Unit icons are blank until it resolves. */
export async function loadIcons(seatColors: string[]): Promise<void> {
  const image = new Image()
  image.src = unitSheetUrl
  await image.decode()
  const canvas = document.createElement("canvas")
  canvas.width = image.width
  canvas.height = image.height
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.drawImage(image, 0, 0)
  const source = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const rules: string[] = []
  mapSheets = seatColors.map((color, seat) => {
    const body = parseHex(color)
    const tones = [mix(body, [255, 255, 255], 0.3), body, mix(body, [0, 0, 0], 0.35)]
    const ready = new ImageData(new Uint8ClampedArray(source.data), source.width, source.height)
    const done = new ImageData(new Uint8ClampedArray(source.data), source.width, source.height)
    for (let i = 0; i < ready.data.length; i += 4) {
      const tone = TEAM.indexOf((ready.data[i] << 16) | (ready.data[i + 1] << 8) | ready.data[i + 2])
      if (tone !== -1) ready.data.set(tones[tone], i)
      done.data.set(mix([ready.data[i], ready.data[i + 1], ready.data[i + 2]], [40, 44, 48], 0.55), i)
    }
    rules.push(`.sprite[data-seat="${seat}"] { background-image: url(${toCanvas(ready).toDataURL()}); }`)
    return { ready: toCanvas(ready, MAP_ZOOM), done: toCanvas(done, MAP_ZOOM) }
  })
  const style = document.createElement("style")
  style.textContent = rules.join("\n")
  document.head.append(style)
}

/** HTML for a unit's icon in a seat's colour, `zoom` screen pixels per art pixel. */
export function unitIcon(type: string, seat: number, zoom = 1): string {
  const size = UNIT_CELL * zoom
  const style = `width:${size}px;height:${size}px;background-size:${UNITS.length * size}px ${size}px;background-position:${-UNITS.indexOf(type) * size}px 0`
  return `<span class="sprite" data-seat="${seat}" style="${style}"></span>`
}

/** HTML for an order's icon. */
export function orderIcon(icon: OrderIcon): string {
  return `<span class="icon" style="background-position:${-ORDERS.indexOf(icon) * ORDER_CELL}px 0"></span>`
}

/** Draws a unit's icon on the map, its cell centred on (x, y). */
export function drawUnitIcon(ctx: CanvasRenderingContext2D, type: string, seat: number, x: number, y: number, look: { faceLeft: boolean; done: boolean }) {
  const sheets = mapSheets[seat]
  if (!sheets) return
  const cell = UNIT_CELL * MAP_ZOOM
  ctx.save()
  ctx.translate(x, y)
  if (look.faceLeft) ctx.scale(-1, 1)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  // A pale rim, so that a unit stands out from terrain of its own colour. Shadows ignore the context's scale.
  ctx.shadowColor = "rgb(255 255 255 / 80%)"
  ctx.shadowBlur = 2.5 * ctx.getTransform().a
  const size = UNIT_CELL * MAP_SCALE
  ctx.drawImage(look.done ? sheets.done : sheets.ready, UNITS.indexOf(type) * cell, 0, cell, cell, -size / 2, -size / 2, size, size)
  ctx.restore()
}
