// Map files and their validation, as specified under "Map file" in docs/specs/02-game-rules.md.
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
