// The map's terrain in pixel art, in two parts.
// - The ground is computed, not drawn from a sheet: one colour per art pixel, from the pixel's tile and
//   that tile's neighbours, so that roads and rivers run from tile to tile and the sea breaks on the
//   coast. It is baked once per map into one image.
// - Woods, Mountain, and Reef tiles carry a sprite from `assets/terrain.png`, one row of CELL x CELL
//   cells with two variants each, drawn on the same pixel grid as the ground.
import type { Tile } from "@game/protocol"
import { neighbours, pixelToTile, tileToPixel } from "@game/engine"
import sheetUrl from "./assets/terrain.png"
import { loadPixels, toCanvas } from "./icons"

/** Map units per art pixel. */
const PIXEL = 1.5
// As in icons.ts: enlarged with hard pixel edges, then smoothed down to the size the map is shown at.
const GROUND_ZOOM = 3
const FEATURE_ZOOM = 4
const CELL = 24
/** The first of each terrain's two cells in the sheet. */
const FEATURES: Record<string, number> = { woods: 0, mountain: 2, reef: 4 }

/** Where the map's tiles are, in map units: hexes of circumradius `size`, tile (0,0) centred on (x0, y0). */
export interface MapLayout {
  size: number
  x0: number
  y0: number
  width: number
  height: number
}

interface TerrainMap {
  width: number
  height: number
  /** One terrain id per tile, row by row. */
  tiles: string[]
}

const SQRT3_2 = Math.sqrt(3) / 2
/** Unit vectors toward a tile's neighbours, in the order of the engine's `neighbours`: W, E, NW, NE, SW, SE. */
const DIRS = [
  [-1, 0],
  [1, 0],
  [-0.5, -SQRT3_2],
  [0.5, -SQRT3_2],
  [-0.5, SQRT3_2],
  [0.5, SQRT3_2],
]
const OPPOSITE = [1, 0, 5, 4, 3, 2]
/**
 * Three road tiles that all touch would draw a triangle of road. The two in one row keep the road between
 * them and the third joins only the western one: a road toward the neighbour in a direction listed here is
 * left out when the neighbour in the direction it maps to is also road.
 */
const SHORTCUT: Record<number, number> = { 2: 0, 3: 2, 4: 0, 5: 4 }
/** Each tile darkens the pixels along these three edges, so every edge two tiles share gets one seam. */
const SEAM_DIRS = [1, 4, 5]

const GRASS = 0x8fbf5a
const GRASS_DARK = 0x7aad4b
const GRASS_LIGHT = 0xa5d06f
const WOODS_FLOOR = 0x6fa348
const WOODS_DARK = 0x5c9040
const FOOTHILL = 0xa9ad72
const FOOTHILL_DARK = 0x93975f
const SAND = 0xe3d28f
const SAND_DARK = 0xd1bf78
const SAND_LIGHT = 0xf0e4ad
const SAND_WET = 0xcbb878
const SEA = 0x2f6aa8
const SEA_LIGHT = 0x4d86c2
const SEA_DARK = 0x285d96
const SHALLOWS = 0x4a8fcb
const FOAM = 0xd7ebf7
const RIVER = 0x4a90c8
const RIVER_LIGHT = 0x76b0e0
const RIVER_BANK = 0x3873a6
const ROAD = 0xd4c493
const ROAD_DARK = 0xc2b180
const ROAD_EDGE = 0x9f9164
const DECK = 0xc4a271
const DECK_DARK = 0xa5855a
const RAIL = 0x5a4a36
const PAVING = 0xb9b4a6
const PAVING_DARK = 0xa9a495

/** One flat colour per terrain, for the map editor's palette. */
const SWATCHES: Record<string, number> = { plains: GRASS, road: ROAD, woods: 0x4f8a42, mountain: 0x9a8a72, river: RIVER, bridge: DECK, shoal: SAND, sea: SEA, reef: 0x3d7f9e }

/** The palette colour of terrain `id`; buildings, and ids the rules do not know, get the paving buildings stand on. */
export const swatch = (id: string) => `#${(SWATCHES[id] ?? PAVING).toString(16).padStart(6, "0")}`

const OPEN_WATER = ["sea", "reef"]
const FLOWING = ["river", "bridge"]
/** What a road runs up to: more road, and the buildings it serves. */
const ROAD_ENDS = ["road", "bridge", "hq", "city", "factory", "airport", "port"]

/** A repeatable pseudo-random number from 0 to 99 for a pair of integers. */
function noise(x: number, y: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) % 100
}

/** What the ground of one tile depends on. */
interface TileGround {
  id: string
  cx: number
  cy: number
  /** The terrain of the six neighbours; null off the map. */
  around: (string | null)[]
  /** Directions in which this tile's road or bridge deck continues. */
  roads: number[]
  /** Directions in which this tile's river continues. */
  flows: number[]
}

function tileGround(map: TerrainMap, layout: MapLayout, tile: Tile): TileGround {
  const id = map.tiles[tile.row * map.width + tile.col]
  const centre = tileToPixel(tile, layout.size)
  const around = neighbours(tile).map((n) =>
    n.col >= 0 && n.col < map.width && n.row >= 0 && n.row < map.height ? map.tiles[n.row * map.width + n.col] : null,
  )
  const toward = (test: (terrain: string | null, k: number) => boolean) => DIRS.map((_, k) => k).filter((k) => test(around[k], k))
  const roadEnd = (a: string | null) => a !== null && ROAD_ENDS.includes(a)
  const road = (a: string | null) => a === "road" || a === "bridge"
  const shortcut = (a: string | null, k: number) => {
    const third = around[SHORTCUT[k]]
    // Buildings draw no road, so two of them and this tile make no triangle.
    return k in SHORTCUT && roadEnd(third) && (road(a) || road(third))
  }
  let roads = road(id) ? toward((a, k) => roadEnd(a) && !shortcut(a, k)) : []
  // A road that leads nowhere lies east to west across its tile.
  if (id === "road" && roads.length === 0) roads = [0, 1]
  if (id === "bridge") {
    // A bridge spans its tile: a deck with one end continues to the opposite side, and one with none joins the land around it.
    if (roads.length === 1) roads.push(OPPOSITE[roads[0]])
    if (roads.length === 0) roads = toward((a) => a !== null && !OPEN_WATER.includes(a) && !FLOWING.includes(a))
    if (roads.length === 0) roads = [0, 1]
  }
  // A river at the left or right edge of the map flows off it.
  const flows = FLOWING.includes(id) ? toward((a, k) => (a === null ? k < 2 : OPEN_WATER.includes(a) || FLOWING.includes(a))) : []
  return { id, cx: centre.x + layout.x0, cy: centre.y + layout.y0, around, roads, flows }
}

/** Distance from a point, relative to a tile's centre, to the strips that run from the centre `length` far in each of `dirs`. */
function toStrips(dirs: number[], dx: number, dy: number, length: number): number {
  let best = Math.hypot(dx, dy)
  for (const k of dirs) {
    const [ux, uy] = DIRS[k]
    const along = Math.max(0, Math.min(length, dx * ux + dy * uy))
    best = Math.min(best, Math.hypot(dx - along * ux, dy - along * uy))
  }
  return best
}

/** `plain`, with one pixel in `darker` percent swapped for `dark` and one in `lighter` percent for `light`. */
function speckled(n: number, plain: number, dark: number, darker: number, light = plain, lighter = 0): number {
  return n < darker ? dark : n >= 100 - lighter ? light : plain
}

function grass(px: number, py: number): number {
  // Tufts are two pixels wide.
  const n = Math.min(noise(px, py), noise(px - 1, py))
  return n < 2 ? GRASS_DARK : noise(px, py) >= 98 ? GRASS_LIGHT : GRASS
}

/** Open water with short wave crests, in rows that shift from one to the next. */
function waves(px: number, py: number): number {
  if (py % 4 !== 1) return SEA
  const band = Math.floor(py / 4)
  const x = px + band * 5
  const crest = noise(Math.floor(x / 9), band) % 4
  return crest === 0 && x % 9 < 4 ? SEA_LIGHT : crest === 1 && x % 9 < 2 ? SEA_DARK : SEA
}

/** The colour of the art pixel (px, py), which lies (dx, dy) map units from the centre of tile `g`. */
function groundColour(g: TileGround, dx: number, dy: number, px: number, py: number, inradius: number): number {
  const n = noise(px, py)
  /** Distance to the edge shared with neighbour `k`. */
  const edge = (k: number) => inradius - (dx * DIRS[k][0] + dy * DIRS[k][1])
  switch (g.id) {
    case "sea":
    case "reef": {
      // Surf where the water meets land, except across the mouth of a river.
      let shore = Infinity
      for (let k = 0; k < 6; k++) {
        const a = g.around[k]
        if (a === null || OPEN_WATER.includes(a)) continue
        if (FLOWING.includes(a) && Math.abs(dy * DIRS[k][0] - dx * DIRS[k][1]) < 9) continue
        shore = Math.min(shore, edge(k))
      }
      return shore < 1.6 && n % 5 !== 0 ? FOAM : shore < 4.2 ? SHALLOWS : waves(px, py)
    }
    case "shoal": {
      const wet = g.around.some((a, k) => a !== null && OPEN_WATER.includes(a) && edge(k) < 3.6)
      return wet ? SAND_WET : speckled(n, SAND, SAND_DARK, 4, SAND_LIGHT, 3)
    }
    case "woods":
      return speckled(n, WOODS_FLOOR, WOODS_DARK, 6)
    case "mountain":
      return speckled(n, FOOTHILL, FOOTHILL_DARK, 6)
    case "plains":
      return grass(px, py)
    case "road": {
      const d = toStrips(g.roads, dx, dy, inradius + PIXEL)
      return d < 4.4 ? speckled(n, ROAD, ROAD_DARK, 7) : d < 5.9 ? ROAD_EDGE : grass(px, py)
    }
    case "river":
    case "bridge": {
      if (g.id === "bridge") {
        const d = toStrips(g.roads, dx, dy, inradius + PIXEL)
        // Planks, as a hatch that reads the same whichever way the deck runs.
        if (d < 6.8) return d >= 5 ? RAIL : (px + py) % 3 === 0 ? DECK_DARK : DECK
      }
      const d = toStrips(g.flows, dx, dy, inradius + PIXEL)
      return d < 8.2 ? speckled(n, RIVER, RIVER_LIGHT, 6) : d < 9.8 ? RIVER_BANK : grass(px, py)
    }
    default:
      // Buildings stand on paving.
      return speckled(n, PAVING, PAVING_DARK, 5)
  }
}

const darken = (rgb: number) => (((rgb >> 16) * 0.8) << 16) | ((((rgb >> 8) & 255) * 0.8) << 8) | ((rgb & 255) * 0.8)

/** The baked ground of a map: its art pixels, and the canvas the map draws, which holds them enlarged. */
interface Ground {
  width: number
  height: number
  /** The terrain ids the pixels were coloured from. */
  tiles: string[]
  image: ImageData
  pixels: HTMLCanvasElement
  canvas: HTMLCanvasElement
}

/** Colours the art pixels of `ground` in a rectangle from the map's tiles, and copies them to its canvas. */
function paintGround(ground: Ground, map: TerrainMap, layout: MapLayout, left: number, top: number, width: number, height: number) {
  const { image } = ground
  const inradius = layout.size * SQRT3_2
  const grounds: TileGround[] = []
  for (let py = top; py < top + height; py++) {
    for (let px = left; px < left + width; px++) {
      const x = (px + 0.5) * PIXEL
      const y = (py + 0.5) * PIXEL
      const tile = pixelToTile(x - layout.x0, y - layout.y0, layout.size)
      if (tile.col < 0 || tile.col >= map.width || tile.row < 0 || tile.row >= map.height) continue
      const g = (grounds[tile.row * map.width + tile.col] ??= tileGround(map, layout, tile))
      const dx = x - g.cx
      const dy = y - g.cy
      let rgb = groundColour(g, dx, dy, px, py, inradius)
      if (SEAM_DIRS.some((k) => g.around[k] !== null && inradius - (dx * DIRS[k][0] + dy * DIRS[k][1]) < PIXEL)) rgb = darken(rgb)
      image.data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], (py * image.width + px) * 4)
    }
  }
  ground.pixels.getContext("2d")!.putImageData(image, 0, 0, left, top, width, height)
  const ctx = ground.canvas.getContext("2d")!
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(ground.pixels, left, top, width, height, left * GROUND_ZOOM, top * GROUND_ZOOM, width * GROUND_ZOOM, height * GROUND_ZOOM)
}

function bakeGround(map: TerrainMap, layout: MapLayout): Ground {
  const image = new ImageData(Math.ceil(layout.width / PIXEL), Math.ceil(layout.height / PIXEL))
  const pixels = document.createElement("canvas")
  pixels.width = image.width
  pixels.height = image.height
  const canvas = document.createElement("canvas")
  canvas.width = image.width * GROUND_ZOOM
  canvas.height = image.height * GROUND_ZOOM
  const ground = { width: map.width, height: map.height, tiles: [...map.tiles], image, pixels, canvas }
  paintGround(ground, map, layout, 0, 0, image.width, image.height)
  return ground
}

/** Brings `ground` up to date with a map of its size: a tile that changed repaints itself and its neighbours, whose roads, rivers, and shores depend on it. */
function updateGround(ground: Ground, map: TerrainMap, layout: MapLayout) {
  const changed: Tile[] = []
  map.tiles.forEach((id, i) => {
    if (id !== ground.tiles[i]) changed.push({ col: i % map.width, row: Math.floor(i / map.width) })
  })
  if (changed.length === 0) return
  ground.tiles = [...map.tiles]
  // Tile by tile is for the map editor's brush; another map of the same size is quicker painted whole.
  if (changed.length > 8) return paintGround(ground, map, layout, 0, 0, ground.image.width, ground.image.height)
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v))
  for (const tile of changed) {
    const centre = tileToPixel(tile, layout.size)
    // The tile and the ring around it: three inradii left and right, and two and a half circumradii up and down.
    const reachX = layout.size * SQRT3_2 * 3
    const reachY = layout.size * 2.5
    const left = clamp(Math.floor((centre.x + layout.x0 - reachX) / PIXEL), ground.image.width)
    const right = clamp(Math.ceil((centre.x + layout.x0 + reachX) / PIXEL), ground.image.width)
    const top = clamp(Math.floor((centre.y + layout.y0 - reachY) / PIXEL), ground.image.height)
    const bottom = clamp(Math.ceil((centre.y + layout.y0 + reachY) / PIXEL), ground.image.height)
    paintGround(ground, map, layout, left, top, right - left, bottom - top)
  }
}

let baked: Ground | null = null
let features: HTMLCanvasElement | null = null

/** Loads the terrain sheet. The woods, mountains, and reefs are bare until it resolves. */
export async function loadTerrain(): Promise<void> {
  features = toCanvas(await loadPixels(sheetUrl), FEATURE_ZOOM)
}

/** Draws the ground of the whole map, from the context's origin. */
export function drawGround(ctx: CanvasRenderingContext2D, map: TerrainMap, layout: MapLayout) {
  // The map editor changes a map's tiles in place, and a new game state carries an equal copy, so the ids are compared.
  if (baked?.width === map.width && baked.height === map.height) updateGround(baked, map, layout)
  else baked = bakeGround(map, layout)
  const { canvas } = baked
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(canvas, 0, 0, (canvas.width / GROUND_ZOOM) * PIXEL, (canvas.height / GROUND_ZOOM) * PIXEL)
}

/** Draws what stands on a tile of terrain `id`, if anything does, on the tile centred on (x, y). */
export function drawFeature(ctx: CanvasRenderingContext2D, id: string, tile: Tile, x: number, y: number) {
  const first = FEATURES[id]
  if (first === undefined || !features) return
  const variant = noise(tile.col, tile.row) % 2
  const cell = CELL * FEATURE_ZOOM
  const size = CELL * PIXEL
  // On the ground's pixel grid.
  const snap = (v: number) => Math.round(v / PIXEL) * PIXEL
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(features, (first + variant) * cell, 0, cell, cell, snap(x - size / 2), snap(y - size / 2), size, size)
}
