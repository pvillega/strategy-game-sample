# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pillow"]
# ///
"""Builds the icon sheets of the web client, src/assets/units.png, buildings.png, terrain.png, and actions.png, from
the sprite sheets an image model generated: units-raw.png and so on in this directory. The unit sheet comes
from two of them: units-raw.png, then drones-raw.png with the drone units of docs/specs/06-drones-and-doctrines.md.

The generated sheets look like pixel art but are not: their "pixels" are several real pixels wide and
slightly uneven. Each icon is cut out, scaled down to one real pixel per art pixel, snapped to a fixed
palette, and placed in a CELL x CELL cell of a one-row sheet. In the unit and building sheets the three
team tones are exact colours, which the client swaps for each seat's colour (src/icons.ts).

Usage: uv run apps/web/art/build.py units|buildings|terrain|actions [preview.png]

The preview shows the built sheet at 4x on the panels' background, or on grass for the terrain. To replace a sheet, generate one
with the same icons in the same order on a transparent background, save it over the raw file, and set
NATIVE to its art pixel size: about the commonest length of a run of one colour along a row. Try values
near it and keep the one whose preview has the cleanest windows and outlines. To add units, generate a
sheet of them with units-raw.png as the style reference, and add it to SOURCES and its icons to ORDER.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).parent
KIND = sys.argv[1] if len(sys.argv) > 1 else ""
if KIND not in ("units", "buildings", "terrain", "actions"):
    sys.exit(__doc__)
TEAM = [(240, 128, 120), (217, 83, 79), (150, 46, 44)]  # light, base, shade: swapped per seat
if KIND == "units":
    # The icons in the generated sheet, row by row. src/icons.ts lists them in the same order.
    ORDER = ["INF", "BZK", "SCT", "SUP", "LTK", "HTK", "ART", "RKT", "FLK", "SAM", "THL", "GUN", "FTR", "BMR", "LSH", "CRU", "SUB", "BSH"]
    ORDER += ["RDR", "BDR", "DTM", "NDR", "JAM"]
    CELL = 40
    NATIVE = 5.9  # source pixels per art pixel
    # The second sheet's art pixels are larger; this size also keeps its soldier and truck as big as the first sheet's.
    SOURCES = [("units-raw.png", NATIVE), ("drones-raw.png", 10.2)]
    PER_ROW = 6
elif KIND == "buildings":
    ORDER = ["hq", "city", "factory", "airport", "port"]
    CELL = 40
    NATIVE = 13.0
    PER_ROW = 3
elif KIND == "terrain":
    # What stands on Woods, Mountain, and Reef tiles, two variants each. src/terrain.ts draws the ground itself.
    ORDER = ["woods-a", "woods-b", "mountain-a", "mountain-b", "reef-a", "reef-b"]
    CELL = 24
    NATIVE = 17.8
    PER_ROW = 3
else:
    ORDER = ["move", "attack", "capture", "load", "unload", "join", "supply", "dive", "surface", "wait", "cancel", "back", "done", "build", "endTurn"]
    CELL = 24
    NATIVE = 10.0
    PER_ROW = 5
if KIND != "units":
    SOURCES = [(f"{KIND}-raw.png", NATIVE)]
if KIND == "actions":
    PALETTE = [(26, 26, 26), (85, 85, 85), (200, 200, 200), (240, 240, 240), (224, 176, 32), (217, 83, 79), (76, 175, 80), (74, 127, 217)]
elif KIND == "terrain":
    PALETTE = [
        (28, 58, 26),  # leaves: outline, dark, mid, light
        (47, 95, 42),
        (63, 122, 53),
        (95, 160, 74),
        (107, 74, 47),  # trunk
        (69, 58, 44),  # rock: outline, shade, mid, light
        (111, 96, 76),
        (138, 122, 98),
        (176, 160, 128),
        (240, 240, 240),  # snow
        (232, 244, 248),  # foam
        (143, 196, 224),  # splash
    ]
else:
    PALETTE = TEAM + [
        (26, 26, 26),  # outline
        (85, 85, 85),
        (140, 140, 140),
        (200, 200, 200),
        (245, 245, 245),
        (240, 196, 160),  # skin
    ]
PAL = np.array(PALETTE, dtype=np.float64)


def runs(profile, min_gap):
    spans, start = [], None
    for i, v in enumerate(list(profile) + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            spans.append([start, i])
            start = None
    merged = []
    for s in spans:
        if merged and s[0] - merged[-1][1] < min_gap:
            merged[-1][1] = s[1]
        else:
            merged.append(s)
    return merged


def boxes(a):
    mask = a[..., 3] > 128
    out = []
    for y0, y1 in runs(mask.sum(axis=1) > 2, 40):
        for x0, x1 in runs(mask[y0:y1].sum(axis=0) > 0, 6):
            ys = np.where(mask[y0:y1, x0:x1].any(axis=1))[0]
            out.append((x0, y0 + ys[0], x1, y0 + ys[-1] + 1))
    return out


def snap(rgb):
    """Nearest palette colour; where there are team tones, the reds are pulled apart from the greys by saturation."""
    if KIND in ("actions", "terrain"):
        return min(range(len(PALETTE)), key=lambda i: ((PAL[i] - rgb) ** 2).sum())
    r, g, b = rgb
    mx, mn = max(rgb), min(rgb)
    sat = 0 if mx == 0 else (mx - mn) / mx
    reddish = sat > 0.35 and r == mx and r - max(g, b) > 30
    skin = sat > 0.12 and sat < 0.45 and r > 190 and g > 150 and r > g > b
    if skin:
        return 8
    candidates = range(0, 3) if reddish else range(3, 8)
    return min(candidates, key=lambda i: ((PAL[i] - rgb) ** 2).sum())


def shrink(crop, native):
    """Scales a crop down to art pixels, `native` source pixels each: an output pixel takes the most common snapped colour in its block."""
    a = np.array(crop).astype(np.float64)
    h, w = a.shape[:2]
    ow, oh = max(1, round(w / native)), max(1, round(h / native))
    out = np.zeros((oh, ow, 4), dtype=np.uint8)
    for oy in range(oh):
        for ox in range(ow):
            y0, y1 = int(oy * h / oh), max(int((oy + 1) * h / oh), int(oy * h / oh) + 1)
            x0, x1 = int(ox * w / ow), max(int((ox + 1) * w / ow), int(ox * w / ow) + 1)
            block = a[y0:y1, x0:x1].reshape(-1, 4)
            solid = block[block[:, 3] > 128]
            if len(solid) < len(block) * 0.5:
                continue
            votes = {}
            for px in solid:
                i = snap(tuple(px[:3]))
                votes[i] = votes.get(i, 0) + 1
            out[oy, ox, :3] = PALETTE[max(votes, key=votes.get)]
            out[oy, ox, 3] = 255
    return Image.fromarray(out)


sprites = []
for name, native in SOURCES:
    src = Image.open(HERE / name).convert("RGBA")
    sprites += [shrink(src.crop(box), native) for box in boxes(np.array(src))]
assert len(sprites) == len(ORDER), len(sprites)
sheet = Image.new("RGBA", (CELL * len(ORDER), CELL), (0, 0, 0, 0))
for i, sprite in enumerate(sprites):
    print(ORDER[i], sprite.size)
    assert sprite.width <= CELL and sprite.height <= CELL, (ORDER[i], sprite.size)
    # Units stand a little below the middle of their cell, so that on the map the top of a building shows
    # behind them; buildings and action icons are centred.
    top = CELL - sprite.height - (CELL - sprite.height) // 4 if KIND == "units" else (CELL - sprite.height) // 2
    sheet.paste(sprite, (i * CELL + (CELL - sprite.width) // 2, top))
sheet.save(HERE.parent / "src" / "assets" / f"{KIND}.png", optimize=True)
if len(sys.argv) > 2:
    # The sheet in rows at 4x on the panel's background colour, for looking at.
    rows = -(-len(ORDER) // PER_ROW)
    background = (143, 191, 90, 255) if KIND == "terrain" else (18, 21, 24, 255)
    big = Image.new("RGBA", (PER_ROW * CELL * 4, rows * CELL * 4), background)
    for i in range(len(ORDER)):
        cell = sheet.crop((i * CELL, 0, (i + 1) * CELL, CELL)).resize((CELL * 4, CELL * 4), Image.NEAREST)
        big.alpha_composite(cell, ((i % PER_ROW) * CELL * 4, (i // PER_ROW) * CELL * 4))
    big.save(sys.argv[2])
