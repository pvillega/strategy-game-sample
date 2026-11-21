// Map files and their validation, as specified under "Map file" in docs/specs/02-game-rules.md.
import { neighbours } from "./hex"
import { ENABLED_UNITS, PROPERTY_TYPES, rules, type PropertyType } from "./rules"

export interface MapFile {
  name: string
  width: number
  height: number
  seats: number
  /** One terrain id per tile, row by row. */
  tiles: string[]
  properties: { col: number; row: number; type: PropertyType; owner: number | null }[]
  units: { col: number; row: number; type: string; owner: number }[]
}

/** Returns every problem found; an empty list means the map is valid. */
export function validateMap(map: MapFile): string[] {
  const errors: string[] = []
  const { width, height, seats } = map
  const inBounds = (col: number, row: number) =>
    Number.isInteger(col) && Number.isInteger(row) && col >= 0 && col < width && row >= 0 && row < height
  const terrainAt = (col: number, row: number) => map.tiles[row * width + col]
  const validOwner = (owner: number) => Number.isInteger(owner) && owner >= 0 && owner < seats

  for (const [name, value, min, max] of [
    ["width", width, 8, 40],
    ["height", height, 8, 40],
    ["seats", seats, 2, 4],
  ] as const) {
    if (!Number.isInteger(value) || value < min || value > max) errors.push(`${name} must be ${min} to ${max}`)
  }
  if (errors.length > 0) return errors

  if (map.tiles.length !== width * height) errors.push(`tiles has ${map.tiles.length} entries, expected ${width * height}`)
  map.tiles.forEach((id, i) => {
    if (!rules.terrain[id]) errors.push(`unknown terrain "${id}" at (${i % width},${Math.floor(i / width)})`)
  })

  const propertyAt = new Set<number>()
  for (const p of map.properties) {
    const where = `(${p.col},${p.row})`
    if (!inBounds(p.col, p.row)) {
      errors.push(`property at ${where} is off the map`)
      continue
    }
    if (!PROPERTY_TYPES.includes(p.type)) errors.push(`unknown property type "${p.type}" at ${where}`)
    if (terrainAt(p.col, p.row) !== p.type) errors.push(`${p.type} at ${where} is not on ${p.type} terrain`)
    if (p.owner !== null && !validOwner(p.owner)) errors.push(`property at ${where} has invalid owner ${p.owner}`)
    if (propertyAt.has(p.row * width + p.col)) errors.push(`two properties at ${where}`)
    propertyAt.add(p.row * width + p.col)
  }
  map.tiles.forEach((id, i) => {
    if (PROPERTY_TYPES.includes(id as PropertyType) && !propertyAt.has(i)) {
      errors.push(`${id} terrain at (${i % width},${Math.floor(i / width)}) has no property entry`)
    }
  })

  for (let seat = 0; seat < seats; seat++) {
    const owned = map.properties.filter((p) => p.owner === seat)
    const hqs = owned.filter((p) => p.type === "hq").length
    if (hqs !== 1) errors.push(`seat ${seat} has ${hqs} HQs, expected exactly 1`)
    if (!owned.some((p) => p.type === "factory")) errors.push(`seat ${seat} has no Factory`)
  }
  if (map.properties.some((p) => p.type === "hq" && p.owner === null)) errors.push("an HQ has no owner")

  const unitAt = new Set<number>()
  for (const u of map.units) {
    const where = `(${u.col},${u.row})`
    if (!inBounds(u.col, u.row)) {
      errors.push(`unit at ${where} is off the map`)
      continue
    }
    const type = rules.units[u.type]
    if (!type || !ENABLED_UNITS.includes(u.type)) errors.push(`unit type "${u.type}" at ${where} is not available`)
    else if (rules.terrain[terrainAt(u.col, u.row)]?.moveCost[type.moveType] === undefined) {
      errors.push(`${u.type} at ${where} cannot stand on ${terrainAt(u.col, u.row)}`)
    }
    if (!validOwner(u.owner)) errors.push(`unit at ${where} has invalid owner ${u.owner}`)
    if (unitAt.has(u.row * width + u.col)) errors.push(`two units at ${where}`)
    unitAt.add(u.row * width + u.col)
  }
  return errors
}

/** What one seat starts with on a map, and how far its HQ is from everything else, for map balance. */
export interface SeatStats {
  seat: number
  /** Properties the seat owns at the start, by type. */
  owned: Record<PropertyType, number>
  /** Types of the seat's pre-deployed units. */
  units: string[]
  /**
   * Infantry move cost from the seat's HQ to each neutral property, cheapest first, ignoring units.
   * Infantry moves 3 a turn, so a cost of 7 is three turns of walking. Unreachable properties are left out.
   */
  toNeutral: { type: PropertyType; col: number; row: number; cost: number }[]
  /** Infantry move cost from the seat's HQ to each seat's HQ, by seat (0 for its own); null when unreachable. */
  toHq: (number | null)[]
}

/** Balance figures for each seat of a map with one HQ per seat; null for a seat without exactly one HQ. */
export function mapStats(map: MapFile): (SeatStats | null)[] {
  const hqs = Array.from({ length: map.seats }, (_, seat) => map.properties.filter((p) => p.type === "hq" && p.owner === seat))
  return hqs.map((own, seat) => {
    if (own.length !== 1) return null
    const cost = footCosts(map, own[0])
    const at = (p: { col: number; row: number }) => cost[p.row * map.width + p.col]
    const owned = Object.fromEntries(PROPERTY_TYPES.map((t) => [t, 0])) as Record<PropertyType, number>
    for (const p of map.properties) if (p.owner === seat && owned[p.type] !== undefined) owned[p.type]++
    return {
      seat,
      owned,
      units: map.units.filter((u) => u.owner === seat).map((u) => u.type),
      toNeutral: map.properties
        .filter((p) => p.owner === null && Number.isFinite(at(p)))
        .map((p) => ({ type: p.type, col: p.col, row: p.row, cost: at(p) }))
        .sort((a, b) => a.cost - b.cost || a.row - b.row || a.col - b.col),
      toHq: hqs.map((h) => (h.length === 1 && Number.isFinite(at(h[0])) ? at(h[0]) : null)),
    }
  })
}

/** Cheapest foot (Infantry) move cost from `from` to every tile, by `row * width + col`; Infinity where unreachable. */
function footCosts(map: MapFile, from: { col: number; row: number }): number[] {
  const cost = Array<number>(map.width * map.height).fill(Infinity)
  cost[from.row * map.width + from.col] = 0
  const open = [{ col: from.col, row: from.row }]
  while (open.length > 0) {
    open.sort((a, b) => cost[b.row * map.width + b.col] - cost[a.row * map.width + a.col])
    const tile = open.pop()!
    const here = cost[tile.row * map.width + tile.col]
    for (const n of neighbours(tile)) {
      if (n.col < 0 || n.row < 0 || n.col >= map.width || n.row >= map.height) continue
      const step = rules.terrain[map.tiles[n.row * map.width + n.col]]?.moveCost.foot
      const k = n.row * map.width + n.col
      if (step === undefined || here + step >= cost[k]) continue
      cost[k] = here + step
      open.push(n)
    }
  }
  return cost
}

/**
 * A map as the JSON of the files in maps/: two-space indents, one line of tiles per map row, and one
 * object per property and unit.
 */
export function formatMap(map: MapFile): string {
  const rows = Array.from({ length: map.height }, (_, row) =>
    `    ${map.tiles.slice(row * map.width, (row + 1) * map.width).map((t) => JSON.stringify(t)).join(", ")}`,
  )
  const list = (items: object[]) => (items.length === 0 ? "[]" : `[\n${items.map((i) => JSON.stringify(i, null, 2).replace(/^/gm, "    ")).join(",\n")}\n  ]`)
  return `{
  "name": ${JSON.stringify(map.name)},
  "width": ${map.width},
  "height": ${map.height},
  "seats": ${map.seats},
  "tiles": [
${rows.join(",\n")}
  ],
  "properties": ${list(map.properties.map(({ col, row, type, owner }) => ({ col, row, type, owner })))},
  "units": ${list(map.units.map(({ col, row, type, owner }) => ({ col, row, type, owner })))}
}
`
}
