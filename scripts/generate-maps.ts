// Generates the milestone 6 starter maps with exact hex-lattice symmetry. Every feature is painted on
// its whole orbit under the map's symmetry group, with owners permuted, so each seat's surroundings are
// an exact image of every other seat's. Only the first-turn compensation Infantry break the symmetry.
// Run: pnpm maps (prints each map and its balance figures) or pnpm maps --write (also rewrites the files in maps/).
// Twin Rivers and Coral Strait were drawn by hand and are not generated here.
import { writeFileSync } from "node:fs"
import { formatMap, mapStats, validateMap, type MapFile } from "../packages/engine/src/map"
import type { PropertyType } from "../packages/engine/src/rules"

type Cube = [number, number, number]
type Tile = { col: number; row: number }
/** A symmetry: maps relative cube coordinates, and permutes seats. */
type Sym = { f: (c: Cube) => Cube; seat: (s: number) => number }

const toCube = (t: Tile): Cube => {
  const q = t.col - (t.row - (t.row & 1)) / 2
  return [q, t.row, -q - t.row]
}
const toTile = ([q, r]: Cube): Tile => ({ col: q + (r - (r & 1)) / 2, row: r })
const rot60: (c: Cube) => Cube = ([q, r, s]) => [-r, -s, -q]
const mirrorY: (c: Cube) => Cube = ([q, r, s]) => [-s, -r, -q] // top ↔ bottom about the centre row
const mirrorX: (c: Cube) => Cube = ([q, r, s]) => [s, r, q] // left ↔ right about the centre tile

function builder(name: string, width: number, height: number, seats: number, centre: Tile, syms: Sym[], playable: (rel: Cube) => boolean, filler: string) {
  const C = toCube(centre)
  const rel = (t: Tile): Cube => {
    const c = toCube(t)
    return [c[0] - C[0], c[1] - C[1], c[2] - C[2]]
  }
  const abs = (c: Cube): Tile => toTile([c[0] + C[0], c[1] + C[1], c[2] + C[2]])
  const inRect = (t: Tile) => t.col >= 0 && t.row >= 0 && t.col < width && t.row < height
  const orbit = (t: Tile) => syms.map((g) => ({ t: abs(g.f(rel(t))), g }))
  const region = (t: Tile) => playable(rel(t)) && orbit(t).every((o) => inRect(o.t))
  const tiles: string[] = []
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) tiles.push(region({ col, row }) ? "plains" : filler)
  const props = new Map<number, { col: number; row: number; type: PropertyType; owner: number | null }>()
  const units: MapFile["units"] = []
  const k = (t: Tile) => t.row * width + t.col
  /** Axial (q, r) relative to the centre, in seat 0's frame. */
  const at = (q: number, r: number): Tile => abs([q, r, -q - r])
  const api = {
    at,
    terrain(t: Tile, id: string) {
      for (const o of orbit(t)) {
        if (!region(o.t)) throw new Error(`${name}: (${t.col},${t.row}) image (${o.t.col},${o.t.row}) is outside the playable region`)
        tiles[k(o.t)] = id
        props.delete(k(o.t))
      }
    },
    prop(t: Tile, type: PropertyType, owner: number | null) {
      for (const o of orbit(t)) {
        if (!region(o.t)) throw new Error(`${name}: property image outside the region`)
        tiles[k(o.t)] = type
        props.set(k(o.t), { col: o.t.col, row: o.t.row, type, owner: owner === null ? null : o.g.seat(owner) })
      }
    },
    /** The image of seat 0's tile `t` in seat `seat`'s base. */
    imageFor(t: Tile, seat: number) {
      const g = syms.find((s) => s.seat(0) === seat)!
      return abs(g.f(rel(t)))
    },
    unit(t: Tile, type: string, owner: number) {
      units.push({ col: t.col, row: t.row, type, owner })
    },
    /** A straight or bent line of tiles from a to b in seat 0's frame (cube interpolation). */
    line(a: Tile, b: Tile): Tile[] {
      const A = rel(a)
      const B = rel(b)
      const n = Math.max(...[0, 1, 2].map((i) => Math.abs(A[i] - B[i])))
      const out: Tile[] = []
      for (let i = 0; i <= n; i++) {
        const f = n === 0 ? 0 : i / n
        const x = A.map((v, j) => v + (B[j] - v) * f + 1e-6 * (j + 1))
        let [q, r, s] = x.map(Math.round)
        const [dq, dr, ds] = [Math.abs(q - x[0]), Math.abs(r - x[1]), Math.abs(s - x[2])]
        if (dq > dr && dq > ds) q = -r - s
        else if (dr > ds) r = -q - s
        out.push(abs([q, r, -q - r]))
      }
      return out
    },
    finish(): MapFile {
      const properties = [...props.values()].sort((a, b) => a.row - b.row || a.col - b.col)
      return { name, width, height, seats, tiles, properties, units }
    },
    region,
  }
  return api
}

function report(map: MapFile) {
  const errors = validateMap(map)
  if (errors.length) throw new Error(`${map.name}: ${errors.join("; ")}`)
  const glyph: Record<string, string> = { plains: ".", road: "=", woods: "♣", mountain: "^", river: "~", bridge: "#", shoal: ",", sea: " ", reef: "*", city: "c", factory: "F", airport: "A", port: "P", hq: "H" }
  console.log(`\n${map.name} ${map.width}×${map.height}, ${map.seats} seats`)
  for (let row = 0; row < map.height; row++) {
    let line = row & 1 ? " " : ""
    for (let col = 0; col < map.width; col++) {
      const p = map.properties.find((x) => x.col === col && x.row === row)
      let g = glyph[map.tiles[row * map.width + col]] ?? "?"
      if (p && p.owner !== null) g = p.type === "hq" ? "H" : p.type === "factory" ? "F" : String(p.owner)
      if (map.units.some((u) => u.col === col && u.row === row)) g = "i"
      line += g + " "
    }
    console.log(line)
  }
  for (const s of mapStats(map)) {
    if (!s) continue
    const near = s.toNeutral.map((n) => `${n.type[0]}${n.cost}`).join(" ")
    console.log(`seat ${s.seat}: owns ${JSON.stringify(s.owned)} units ${s.units.join(",") || "-"} toHQ ${s.toHq.join(",")}\n   neutral ${near}`)
  }
}

const out: MapFile[] = []

// ---- Tri Valley: 3 seats, 120° rotation about the centre tile, land with one neutral Airport each ----
{
  const R = 10
  const width = 22
  const height = 21
  const centre = { col: 10, row: 10 }
  const r120 = (c: Cube) => rot60(rot60(c))
  const syms: Sym[] = [0, 1, 2].map((n) => ({
    f: (c: Cube) => {
      let x = c
      for (let i = 0; i < n; i++) x = r120(x)
      return x
    },
    seat: (s: number) => (s + n) % 3,
  }))
  const dist = (c: Cube) => Math.max(...c.map(Math.abs))
  const b = builder("Tri Valley", width, height, 3, centre, syms, (c) => dist(c) <= R, "sea")
  const { at } = b
  // Shoal coast on the outer ring.
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const t = { col, row }
    const c = toCube(t)
    const C = toCube(centre)
    if (b.region(t) && dist([c[0] - C[0], c[1] - C[1], c[2] - C[2]]) === R) b.terrain(t, "shoal")
  }
  // Mountain ridges along the sector borders split the centre into lanes; woods give cover.
  for (const t of [at(0, -6), at(0, -7), at(1, -8), at(-1, -6), at(0, -2), at(1, -3)]) b.terrain(t, "mountain")
  for (const t of [at(-9, 3), at(-8, 4), at(-10, 6), at(-3, -6), at(-4, -6)]) b.terrain(t, "mountain")
  for (const t of [at(-6, -3), at(-5, -3), at(-3, 2), at(-2, 2), at(-2, 3), at(-7, 2), at(-4, -1), at(-1, -4), at(-2, -5), at(-6, 6), at(-7, 6)]) b.terrain(t, "woods")
  // Paint roads after cover so woods cannot break the ring. Seat 0 sits west of the centre.
  for (const t of b.line(at(-8, 0), at(0, 0))) b.terrain(t, "road")
  for (const t of b.line(at(-5, 0), at(-5, 5))) b.terrain(t, "road")
  for (const t of b.line(at(-5, 5), at(0, 5))) b.terrain(t, "road")
  // Base access and an Airport branch through the southern City.
  for (const t of b.line(at(-8, 0), at(-7, -2))) b.terrain(t, "road")
  for (const t of b.line(at(-8, 0), at(-9, 2))) b.terrain(t, "road")
  for (const t of b.line(at(-9, 2), at(-7, 3))) b.terrain(t, "road")
  for (const t of b.line(at(-7, 3), at(-5, 3))) b.terrain(t, "road")
  // Northern Cities lead from the ring to the contested border City.
  for (const t of b.line(at(-5, 0), at(-4, -3))) b.terrain(t, "road")
  for (const t of b.line(at(-4, -3), at(-2, -3))) b.terrain(t, "road")
  for (const t of b.line(at(-2, -3), at(0, -4))) b.terrain(t, "road")
  // Seat 0's base: HQ, two Factories, one City.
  b.prop(at(-8, 0), "hq", 0)
  b.prop(at(-7, -2), "factory", 0)
  b.prop(at(-9, 2), "factory", 0)
  b.prop(at(-9, 0), "city", 0)
  // Neutral Cities in seat 0's sector, from two to seven tiles of walking, and an Airport behind the front.
  b.prop(at(-6, -1), "city", null)
  b.prop(at(-7, 3), "city", null)
  b.prop(at(-4, -3), "city", null)
  b.prop(at(-4, 2), "city", null)
  b.prop(at(-2, -3), "city", null)
  b.prop(at(-6, 5), "city", null)
  b.prop(at(-5, 3), "airport", null)
  // Contested: the centre City and one City on each sector border, equally far from two HQs.
  b.prop(at(0, 0), "city", null)
  b.prop(at(0, -4), "city", null)
  // Compensation: seats 1 and 2 each start with one Infantry next to their first neutral City.
  for (const seat of [1, 2]) b.unit(b.imageFor(at(-6, 0), seat), "INF", seat)
  out.push(b.finish())
}

// ---- Four Corners: 4 seats, mirrored top-bottom and left-right, land with one neutral Airport each ----
{
  const width = 25
  const height = 19
  const centre = { col: 12, row: 9 }
  // Seats clockwise from the top left: 0 TL, 1 TR, 2 BR, 3 BL.
  const syms: Sym[] = [
    { f: (c) => c, seat: (s) => s },
    { f: mirrorX, seat: (s) => [1, 0, 3, 2][s] },
    { f: mirrorY, seat: (s) => [3, 2, 1, 0][s] },
    { f: (c) => mirrorX(mirrorY(c)), seat: (s) => [2, 3, 0, 1][s] },
  ]
  const b = builder("Four Corners", width, height, 4, centre, syms, () => true, "sea")
  // Work in tile coordinates of the top-left quarter; the builder mirrors them.
  const T = (col: number, row: number) => ({ col, row })
  // Coast: shoal along the playable edge.
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const t = T(col, row)
    if (!b.region(t)) continue
    const edge = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dc, dr]) => !b.region(T(col + dc, row + dr)))
    if (edge) b.terrain(t, "shoal")
  }
  // Terrain cover first; roads cut continuous corridors through it.
  for (const t of [T(7, 1), T(8, 1), T(2, 6), T(2, 7), T(7, 6), T(8, 6), T(10, 5), T(6, 4), T(11, 2)]) b.terrain(t, "woods")
  for (const t of [T(12, 1), T(12, 2), T(12, 6), T(11, 7), T(1, 4), T(9, 7)]) b.terrain(t, "mountain")
  // Roads: each HQ to the centre and to both neighbours.
  for (const t of b.line(T(4, 3), T(12, 9))) b.terrain(t, "road")
  for (const t of b.line(T(4, 3), T(12, 3))) b.terrain(t, "road")
  for (const t of b.line(T(4, 3), T(4, 9))) b.terrain(t, "road")
  // Join the rear base, riverside Cities, and Airport to the main roads and the inner bridge.
  for (const t of b.line(T(2, 3), T(4, 3))) b.terrain(t, "road")
  for (const t of b.line(T(5, 5), T(6, 7))) b.terrain(t, "road")
  for (const t of b.line(T(2, 8), T(4, 8))) b.terrain(t, "road")
  for (const t of b.line(T(9, 6), T(9, 9))) b.terrain(t, "road")
  // A river between the top and bottom halves, crossed by bridges on the roads.
  for (let col = 1; col < width - 1; col++) if (b.region(T(col, 9))) b.terrain(T(col, 9), "river")
  b.terrain(T(4, 9), "bridge")
  b.terrain(T(12, 9), "bridge")
  b.terrain(T(9, 9), "bridge")
  // Seat 0's base.
  b.prop(T(4, 3), "hq", 0)
  b.prop(T(3, 2), "factory", 0)
  b.prop(T(5, 5), "factory", 0)
  b.prop(T(2, 3), "city", 0)
  // Neutral Cities in seat 0's quarter, and one Airport.
  b.prop(T(6, 3), "city", null)
  b.prop(T(3, 6), "city", null)
  b.prop(T(8, 2), "city", null)
  b.prop(T(6, 7), "city", null)
  b.prop(T(10, 4), "city", null)
  b.prop(T(2, 8), "city", null)
  b.prop(T(9, 6), "airport", null)
  // Contested Cities between neighbours and in the middle.
  b.prop(T(12, 4), "city", null)
  b.prop(T(4, 8), "city", null)
  b.prop(T(11, 8), "city", null)
  // Compensation by turn order: seats 1 and 2 one Infantry, seat 3 two.
  for (const seat of [1, 2, 3]) b.unit(b.imageFor(T(5, 3), seat), "INF", seat)
  b.unit(b.imageFor(T(4, 4), 3), "INF", 3)
  out.push(b.finish())
}

for (const map of out) report(map)
if (process.argv.includes("--write")) {
  for (const map of out) writeFileSync(`maps/${map.name.toLowerCase().replace(/ /g, "-")}.json`, formatMap(map))
}
