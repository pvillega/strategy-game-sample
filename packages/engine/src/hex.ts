// The row-shifted hex layout of docs/specs/02-game-rules.md: straight rows, odd rows shifted
// half a tile to the right, tiles drawn with a point at the top.
import type { Tile } from "@game/protocol"

export function neighbours({ col, row }: Tile): Tile[] {
  const odd = row & 1
  return [
    { col: col - 1, row },
    { col: col + 1, row },
    { col: col - 1 + odd, row: row - 1 },
    { col: col + odd, row: row - 1 },
    { col: col - 1 + odd, row: row + 1 },
    { col: col + odd, row: row + 1 },
  ]
}

function axialQ({ col, row }: Tile): number {
  return col - (row - (row & 1)) / 2
}

export function distance(a: Tile, b: Tile): number {
  const dq = axialQ(b) - axialQ(a)
  const dr = b.row - a.row
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2
}

export function sameTile(a: Tile, b: Tile): boolean {
  return a.col === b.col && a.row === b.row
}

const SQRT3 = Math.sqrt(3)

/** Centre of a tile in pixels, for hexes of the given circumradius, with tile (0,0) centred at the origin. */
export function tileToPixel({ col, row }: Tile, size: number): { x: number; y: number } {
  return { x: size * SQRT3 * (col + 0.5 * (row & 1)), y: size * 1.5 * row }
}

/** The tile under a point, in the same coordinates as tileToPixel. May lie outside the map. */
export function pixelToTile(x: number, y: number, size: number): Tile {
  const fq = ((SQRT3 / 3) * x - y / 3) / size
  const fr = ((2 / 3) * y) / size
  const fs = -fq - fr
  let q = Math.round(fq)
  let r = Math.round(fr)
  const s = Math.round(fs)
  const dq = Math.abs(q - fq)
  const dr = Math.abs(r - fr)
  const ds = Math.abs(s - fs)
  if (dq > dr && dq > ds) q = -r - s
  else if (dr > ds) r = -q - s
  // `+ 0` turns the -0 that Math.round gives for small negative values into 0.
  return { col: q + (r - (r & 1)) / 2 + 0, row: r + 0 }
}
