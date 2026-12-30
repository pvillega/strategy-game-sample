// Generates the damage tables of docs/specs/data/rules-v1.json and drones-v1-draft.json from this project's
// own model: every unit has an armour class, every weapon a profile of base damage against each armour
// class, and every unit a primary and an optional secondary weapon, each scaled by the unit's power.
// The model is described in docs/specs/03-data-tables.md; change it here, never in the JSON.
// Run: pnpm rules (prints the tables as Markdown) or pnpm rules --write (also rewrites the damage in the JSON files).
import { readFileSync, writeFileSync } from "node:fs"

type Armour = "soft" | "light" | "armour" | "heavy" | "heli" | "drone" | "plane" | "boat" | "ship" | "capital" | "sub"
type Profile = Partial<Record<Armour, number>>

/** What each unit is hit as. */
const ARMOUR: Record<string, Armour> = {
  INF: "soft", BZK: "soft", DTM: "soft",
  SCT: "light", SUP: "light", ART: "light", RKT: "light", SAM: "light", JAM: "light",
  LTK: "armour", FLK: "armour",
  HTK: "heavy",
  THL: "heli", GUN: "heli",
  RDR: "drone", BDR: "drone",
  FTR: "plane", BMR: "plane",
  LSH: "boat", NDR: "boat",
  CRU: "ship",
  BSH: "capital",
  SUB: "sub",
}

/** Base damage of each weapon at power 100 against each armour class; a missing class cannot be hit. */
const WEAPONS: Record<string, Profile> = {
  rifle: { soft: 50, light: 15, armour: 5, heavy: 2, heli: 15, drone: 25 },
  machineGun: { soft: 60, light: 25, armour: 5, heavy: 1, heli: 25, drone: 30 },
  antiTank: { light: 75, armour: 55, heavy: 25, boat: 15 },
  tankGun: { light: 70, armour: 50, heavy: 25, boat: 15, ship: 10, capital: 5, sub: 5 },
  howitzer: { soft: 85, light: 75, armour: 60, heavy: 40, boat: 55, ship: 45, capital: 30, sub: 40 },
  rockets: { soft: 95, light: 85, armour: 70, heavy: 50, boat: 65, ship: 55, capital: 40, sub: 50 },
  antiAirGun: { soft: 95, light: 45, armour: 20, heavy: 10, heli: 110, drone: 120, plane: 60 },
  antiAirMissile: { heli: 110, plane: 95 },
  airToAir: { heli: 100, plane: 80 },
  airToGround: { light: 60, armour: 45, heavy: 20, heli: 55, boat: 35, ship: 30, capital: 20, sub: 25 },
  bombs: { soft: 100, light: 100, armour: 90, heavy: 75, boat: 90, ship: 80, capital: 60, sub: 80 },
  navalAntiAir: { heli: 105, drone: 110, plane: 60 },
  antiSubmarine: { boat: 25, sub: 85 },
  torpedo: { boat: 90, ship: 50, capital: 60, sub: 55 },
  navalGun: { soft: 90, light: 85, armour: 75, heavy: 55, boat: 90, ship: 80, capital: 50, sub: 50 },
}

type Arm = { weapon: string; power: number; only?: Armour[] }
const GROUND: Armour[] = ["soft", "light", "armour", "heavy"]
const SHIPS: Armour[] = ["boat", "ship", "capital", "sub"]

/** Primary and secondary weapon of every armed unit. Unarmed units (SUP, THL, LSH, RDR, JAM) have none. */
const ARMS: Record<string, [Arm | null, Arm | null]> = {
  INF: [{ weapon: "rifle", power: 100 }, null],
  BZK: [{ weapon: "antiTank", power: 100 }, { weapon: "machineGun", power: 100 }],
  SCT: [{ weapon: "machineGun", power: 110 }, null],
  LTK: [{ weapon: "tankGun", power: 100 }, { weapon: "machineGun", power: 120 }],
  HTK: [{ weapon: "tankGun", power: 145 }, { weapon: "machineGun", power: 140 }],
  ART: [{ weapon: "howitzer", power: 100 }, null],
  RKT: [{ weapon: "rockets", power: 100 }, null],
  FLK: [{ weapon: "antiAirGun", power: 100 }, null],
  SAM: [{ weapon: "antiAirMissile", power: 100 }, null],
  GUN: [{ weapon: "airToGround", power: 100 }, { weapon: "machineGun", power: 120 }],
  FTR: [{ weapon: "airToAir", power: 100 }, null],
  BMR: [{ weapon: "bombs", power: 100 }, null],
  CRU: [{ weapon: "antiSubmarine", power: 100 }, { weapon: "navalAntiAir", power: 100 }],
  SUB: [{ weapon: "torpedo", power: 100 }, null],
  BSH: [{ weapon: "navalGun", power: 100 }, null],
  // The drone units keep the derivations of 06-drones-and-doctrines.md: a Drone Team hits like Artillery
  // at 80%, a Bomber Drone like the Gunship's better weapon at 80%, both against foot units and vehicles
  // only, and a Naval Drone like the Submarine at 130% against ships.
  DTM: [{ weapon: "howitzer", power: 80, only: GROUND }, null],
  BDR: [{ weapon: "gunshipBest", power: 80, only: GROUND }, null],
  NDR: [{ weapon: "torpedo", power: 130, only: SHIPS }, null],
}
WEAPONS.gunshipBest = Object.fromEntries(
  GROUND.map((a) => [a, Math.max(value(ARMS.GUN[0], a) ?? 0, value(ARMS.GUN[1], a) ?? 0)]),
)

/** Values of 10 and up round to the nearest 5; smaller ones to the nearest whole number, at least 1. */
function round(v: number): number {
  return v >= 10 ? Math.round(v / 5) * 5 : Math.max(1, Math.round(v))
}

function value(arm: Arm | null, armour: Armour): number | null {
  if (!arm || (arm.only && !arm.only.includes(armour))) return null
  const base = WEAPONS[arm.weapon][armour]
  return base === undefined ? null : round((base * arm.power) / 100)
}

const BASE = JSON.parse(readFileSync("docs/specs/data/rules-v1.json", "utf8"))
const DRONES = JSON.parse(readFileSync("docs/specs/data/drones-v1-draft.json", "utf8"))
const baseUnits = Object.keys(BASE.units)
const droneUnits = Object.keys(DRONES.units)
const allUnits = [...baseUnits, ...droneUnits]
const UNITS = { ...BASE.units, ...DRONES.units }
for (const u of allUnits) if (!ARMOUR[u]) throw new Error(`${u} has no armour class in scripts/generate-rules.ts`)

/** damage[attacker][defender] = [primary, secondary], for the given attackers and defenders. */
function table(attackers: string[], defenders: string[]) {
  const out: Record<string, Record<string, [number | null, number | null]>> = {}
  for (const a of attackers) {
    if (!ARMS[a]) continue
    const row: Record<string, [number | null, number | null]> = {}
    for (const d of defenders) {
      const pair: [number | null, number | null] = [value(ARMS[a][0], ARMOUR[d]), value(ARMS[a][1], ARMOUR[d])]
      // A secondary weapon is listed only where the primary cannot hit or can run out of ammo.
      if (pair[0] !== null && UNITS[a].ammo === null) pair[1] = null
      if (pair[0] !== null || pair[1] !== null) row[d] = pair
    }
    if (Object.keys(row).length) out[a] = row
  }
  return out
}

// The base file holds base units against base units; the drone file every row and column that involves a drone unit.
const baseDamage = table(baseUnits, baseUnits)
const droneDamage = table(allUnits, allUnits)
// No drone unit can attack a Recon Drone, Bomber Drone, or Naval Drone.
for (const a of droneUnits) for (const d of ["RDR", "BDR", "NDR"]) delete droneDamage[a]?.[d]
for (const [a, row] of Object.entries(droneDamage)) {
  if (!droneUnits.includes(a)) for (const d of baseUnits) delete row[d]
  if (!Object.keys(row).length) delete droneDamage[a]
}

const cell = (p: [number | null, number | null] | undefined) =>
  !p ? "–" : p[1] === null ? `${p[0]}` : `${p[0] ?? "–"}/${p[1]}`
function markdown(rows: string[], cols: string[], damage: typeof baseDamage) {
  const lines = [`| Attacker ↓ / Defender → | ${cols.join(" | ")} |`, `| --- | ${cols.map(() => "---:").join(" | ")} |`]
  for (const a of rows) if (cols.some((d) => damage[a]?.[d])) lines.push(`| ${a} | ${cols.map((d) => cell(damage[a][d])).join(" | ")} |`)
  return lines.join("\n")
}
const merged = Object.fromEntries(allUnits.map((a) => [a, { ...baseDamage[a], ...droneDamage[a] }]))
const armed = (ids: string[]) => ids.filter((a) => ARMS[a])

const classes: Armour[] = ["soft", "light", "armour", "heavy", "heli", "drone", "plane", "boat", "ship", "capital", "sub"]
console.log("## Weapon profiles (03-data-tables.md)\n")
console.log(`| Weapon | ${classes.join(" | ")} |\n| --- | ${classes.map(() => "---:").join(" | ")} |`)
for (const [w, p] of Object.entries(WEAPONS)) if (w !== "gunshipBest") console.log(`| \`${w}\` | ${classes.map((a) => p[a] ?? "–").join(" | ")} |`)
console.log("\n## Arms\n\n| Unit | Primary | Secondary |\n| --- | --- | --- |")
const arm = (x: Arm | null) => (!x ? "–" : `\`${x.weapon}\`${x.power === 100 ? "" : ` × ${x.power}%`}${x.only ? ` (${x.only.join(", ")} only)` : ""}`)
for (const [u, [p, s]] of Object.entries(ARMS)) console.log(`| ${u} | ${arm(p)} | ${arm(s)} |`)

console.log("\n## Base damage (03-data-tables.md)\n")
console.log(markdown(baseUnits, baseUnits, baseDamage))
console.log("\n## Dealt by the new units (06-drones-and-doctrines.md)\n")
const dealtCols = allUnits.filter((d) => droneUnits.some((a) => droneDamage[a]?.[d]))
console.log(markdown(armed(droneUnits), dealtCols, droneDamage))
console.log("\n## Taken by the new units\n")
console.log(markdown(armed(allUnits), droneUnits, merged))

console.log("\n## Where each doctrine is weakest\n")
for (const [attacking, defending] of [["drone", "conventional"], ["conventional", "drone"]]) {
  const builds: string[] = DRONES.doctrines[attacking].units
  const best = DRONES.doctrines[defending].units.map((d: string) => {
    let top = { d, v: 0, by: [] as string[] }
    for (const a of builds) {
      const p = merged[a]?.[d]
      const v = p ? Math.max(p[0] ?? 0, p[1] ?? 0) : 0
      if (v > top.v) top = { d, v, by: [a] }
      else if (v === top.v && v > 0) top.by.push(a)
    }
    return top
  })
  best.sort((x: { v: number }, y: { v: number }) => x.v - y.v)
  for (const b of best.slice(0, 4)) console.log(`${attacking} → ${b.d}: ${b.v} by ${b.by.join(", ")}`)
}

if (process.argv.includes("--write")) {
  BASE.damage = baseDamage
  DRONES.damage = droneDamage
  writeFileSync("docs/specs/data/rules-v1.json", JSON.stringify(BASE, null, 2) + "\n")
  writeFileSync("docs/specs/data/drones-v1-draft.json", JSON.stringify(DRONES, null, 2) + "\n")
}
