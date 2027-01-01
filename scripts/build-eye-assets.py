#!/usr/bin/env python3
"""Build the art and default shapes for custom neutral eyes.

Writes NEW files beside the originals (the originals are untouched, so the game
renders as before until the runtime switches over):
  * eyeless ur-heads for Mao'ao and Omgurku, slit-less Engh-sho snow goggles;
  * the tletingan face disk without its eye stripes, plus each stripe alone;
  * docs/config/eye-geometry.json: eye positions, and default splines fitted to
    the original baked eyes.
Needs Pillow and numpy. Usage: python3 scripts/build-eye-assets.py
"""
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "docs" / "assets"
GEOMETRY = ROOT / "docs" / "config" / "eye-geometry.json"


def load(rel):
    return np.array(Image.open(ASSETS / rel).convert("RGBA")).astype(float)


def save(rel, rgba):
    Image.fromarray(np.clip(rgba + 0.5, 0, 255).astype(np.uint8), "RGBA").save(ASSETS / rel, optimize=True)


def dilate(mask, n=1):
    for _ in range(n):
        padded = np.pad(mask, 1)
        mask = np.zeros_like(mask)
        for dy in range(3):
            for dx in range(3):
                mask |= padded[dy:dy + mask.shape[0], dx:dx + mask.shape[1]]
    return mask


def box_mask(shape, box):
    x0, y0, x1, y1 = box
    mask = np.zeros(shape, bool)
    mask[y0:y1 + 1, x0:x1 + 1] = True
    return mask


def polygon_mask(shape, points):
    image = Image.new("L", (shape[1], shape[0]), 0)
    ImageDraw.Draw(image).polygon([tuple(p) for p in points], fill=255)
    return np.array(image) > 0


def harmonic_fill(rgba, hole, source):
    """Fill `hole` RGB as a smooth continuation of the `source` pixels around it."""
    out = rgba.copy()
    usable = hole | source
    out[hole, :3] = rgba[source, :3].mean(axis=0)
    ys, xs = np.nonzero(hole)
    for _ in range(600):
        total = np.zeros((len(ys), 3))
        count = np.zeros(len(ys))
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny = np.clip(ys + dy, 0, hole.shape[0] - 1)
            nx = np.clip(xs + dx, 0, hole.shape[1] - 1)
            ok = usable[ny, nx]
            total[ok] += out[ny[ok], nx[ok], :3]
            count[ok] += 1
        out[ys, xs, :3] = total / np.maximum(count, 1)[:, None]
    return out


# ---------------------------------------------------------------- spline fits

def stroke_coverage(params, xx, yy):
    """Antialiased coverage of a 3-point, 2-quadratic stroke (same model as js/eye-shapes.js)."""
    p = params[:6].reshape(3, 2)
    curves = params[6:8]
    radii = np.maximum(params[8:11], 0.3)
    best = np.full(xx.shape, -1e9)
    for seg in range(2):
        a, b = p[seg], p[seg + 1]
        control = segment_control(a, b, curves[seg])
        t = np.linspace(0, 1, 33)[:, None]
        pts = (1 - t) ** 2 * a + 2 * (1 - t) * t * control + t ** 2 * b
        rad = radii[seg] + (radii[seg + 1] - radii[seg]) * t[:, 0]
        dist = np.hypot(xx[..., None] - pts[:, 0], yy[..., None] - pts[:, 1])
        best = np.maximum(best, (rad - dist).max(axis=-1))
    return np.clip(best + 0.5, 0, 1)


def segment_control(a, b, curve):
    """Quadratic control point whose curve peaks `curve` px above (positive) the chord."""
    dx, dy = b - a
    length = math.hypot(dx, dy) or 1.0
    nx, ny = -dy / length, dx / length
    if ny > 0 or (ny == 0 and nx > 0):
        nx, ny = -nx, -ny
    return (a + b) / 2 + np.array([nx, ny]) * curve * 2


def fit_eye(target, outer_is_left):
    ys, xs = np.nonzero(target > 0.5)
    x0, x1 = xs.min(), xs.max()
    pad = 4
    yy, xx = np.mgrid[ys.min() - pad:ys.max() + pad + 1, x0 - pad:x1 + pad + 1]
    want = target[ys.min() - pad:ys.max() + pad + 1, x0 - pad:x1 + pad + 1]
    radius = max(1.0, len(xs) / max(1, x1 - x0 + 1) / 2)
    ends = [x0 + radius, (x0 + x1) / 2, x1 - radius]
    if not outer_is_left:
        ends.reverse()
    points = []
    for x in ends:
        near = np.abs(xs - x) <= 2
        points.append((x, ys[near].mean()))
    params = np.array([v for p in points for v in p] + [0, 0] + [radius] * 3, float)

    # Keep the three points spread along the eye (never folded back), so that
    # dragging one behaves like dragging that part of the eye.
    start = params[[0, 2, 4]].copy()

    def loss(value):
        spread = ((value[[0, 2, 4]] - start) ** 2).sum()
        return ((stroke_coverage(value, xx, yy) - want) ** 2).sum() + 0.15 * (value[6:8] ** 2).sum() + 0.5 * spread

    best = loss(params)
    for step in (2.0, 1.0, 0.5, 0.25, 0.1):
        for _ in range(40):
            improved = False
            for i in range(len(params)):
                for sign in (1, -1):
                    trial = params.copy()
                    trial[i] += sign * step
                    if i >= 8 and not 0.5 <= trial[i] <= 5:
                        continue
                    score = loss(trial)
                    if score < best - 1e-6:
                        params, best, improved = trial, score, True
                        break
            if not improved:
                break
    model = stroke_coverage(params, xx, yy) > 0.5
    real = want > 0.5
    iou = (model & real).sum() / max(1, (model | real).sum())
    return {
        "points": [[round(float(params[i]), 2), round(float(params[i + 1]), 2)] for i in (0, 2, 4)],
        "curves": [round(float(v), 2) for v in params[6:8]],
        "radii": [round(float(max(0.5, v)), 2) for v in params[8:11]],
        "fitOverlap": round(float(iou), 3),
    }


# ------------------------------------------------------------------ Mao'ao

def build_mao(gender, boxes):
    folder = f"fightersprites/mao-ao-{gender}/untinted_regions"
    art = load(f"{folder}/ur-head.png")
    out = art.copy()
    eyes = {}
    for side, box in boxes.items():
        area = box_mask(art.shape[:2], box)
        target = np.where(area, art[..., 3] / 255, 0)
        eyes[side] = fit_eye(target, side == "left")
        out[area] = 0
    save(f"{folder}/ur-head_noeyes.png", out)
    return {"eyeless": f"{folder}/ur-head_noeyes.png", "overlays": "cosmetics/appearance/mao-ao/eyes/",  # Eye rings bend with the eyes.
            "eyes": eyes}


# ----------------------------------------------------- eyes painted on a surface

def painted_eyes(art, boxes, surface, tone, core_below, interior):
    """Fit and paint over dark eyes sitting on a lighter shaded surface."""
    eyes = {}
    luma = art[..., :3].max(axis=2)
    hole = np.zeros(luma.shape, bool)
    for side, box in boxes.items():
        core = box_mask(luma.shape, box) & interior & (luma < core_below)
        near = dilate(core, 2) & interior
        target = np.where(near, np.clip((tone - luma) / (tone * 0.85), 0, 1), 0)
        eyes[side] = fit_eye(target, side == "left")
        hole |= dilate(core, 3) & interior
    return harmonic_fill(art, hole, surface & interior & ~hole), eyes


def erode(mask, n):
    return ~dilate(~mask, n)


def build_omgurku():
    folder = "fightersprites/engh-sho-m/untinted_regions"
    art = load(f"{folder}/ur-head_omgurku_m.png")
    face = polygon_mask(art.shape[:2], [(104, 60), (151, 60), (151, 120), (104, 120)]) & (art[..., 3] > 127)
    depth = silhouette_depth(face)
    luma = art[..., :3].max(axis=2)
    interior = depth > 3.5
    eyes = {}
    holes = np.zeros(face.shape, bool)
    for side, box in {"left": (112, 83, 127, 90), "right": (138, 83, 149, 90)}.items():
        core = box_mask(face.shape, box) & interior & (luma < 50)
        target = np.where(dilate(core, 2) & interior, np.clip((140 - luma) / 119, 0, 1), 0)
        eyes[side] = fit_eye(target, side == "left")
        holes |= dilate(core, 3) & (depth > 2.5)
    nose = box_mask(face.shape, (108, 97, 150, 112))
    out = shaded_fill(art, holes, face & ~holes & ~dilate(holes, 2) & ~nose, face, depth)
    save(f"{folder}/ur-head_noeyes_omgurku_m.png", out)
    return {"eyeless": f"{folder}/ur-head_noeyes_omgurku_m.png", "eyes": eyes}


def build_goggles(gender, name):
    folder = f"cosmetics/appearance/engh-sho-{gender}"
    art = load(f"{folder}/{name}.png")
    interior = erode(art[..., 3] > 127, 3)
    luma = art[..., :3].max(axis=2)
    out, eyes = painted_eyes(art, {"left": (113, 68, 128, 73), "right": (140, 66, 153, 71)},
                             luma > 150, 205.0, 90.0, interior)
    save(f"{folder}/snowgoggles_noslits.png", out)
    return {"eyeless": f"{folder}/snowgoggles_noslits.png", "slitSource": f"{folder}/{name}.png", "eyes": eyes}


# --------------------------------------------------------------- tletingan

def silhouette_depth(solid):
    """Euclidean distance in from the silhouette, for every solid pixel."""
    oy, ox = np.nonzero(~solid)
    depth = np.zeros(solid.shape)
    for y, x in zip(*np.nonzero(solid)):
        depth[y, x] = math.sqrt(((oy - y) ** 2 + (ox - x) ** 2).min())
    return depth


def shaded_fill(art, holes, known, solid, depth):
    """Continue cel shading into `holes`: sample `known` pixels at a similar depth and bearing."""
    ys, xs = np.nonzero(solid)
    cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    squash = (ys.max() - ys.min()) / (xs.max() - xs.min())
    grid_y, grid_x = np.mgrid[0:solid.shape[0], 0:solid.shape[1]]
    angle = np.arctan2((grid_y - cy) / squash, grid_x - cx)
    ky, kx = np.nonzero(known)
    out = art.copy()
    for y, x in zip(*np.nonzero(holes)):
        turn = np.angle(np.exp(1j * (angle[ky, kx] - angle[y, x])))
        cost = ((depth[ky, kx] - depth[y, x]) * 5.0) ** 2 + (turn * 14.0) ** 2
        nearest = np.argsort(cost)[:24]
        weight = 1 / (1 + cost[nearest])
        out[y, x, :3] = (art[ky[nearest], kx[nearest], :3] * weight[:, None]).sum(axis=0) / weight.sum()
    # Soften sampling seams away from the shaded rim.
    middle = holes & (depth > 5)
    for _ in range(6):
        blurred = out[..., :3].copy()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            blurred += np.roll(out[..., :3], (dy, dx), axis=(0, 1))
        out[middle, :3] = blurred[middle] / 5
    return out


def largest_blob(mask):
    seen = np.zeros_like(mask)
    best = []
    for start in zip(*np.nonzero(mask)):
        if seen[start]:
            continue
        seen[start] = True
        stack, blob = [start], []
        while stack:
            y, x = stack.pop()
            blob.append((y, x))
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        if len(blob) > len(best):
            best = blob
    out = np.zeros_like(mask)
    for point in best:
        out[point] = True
    return out


def outlined_stripe(art, fill, width):
    """The grey fill with a pure black outline `width` px wide, clipped to the disk."""
    fy, fx = np.nonzero(fill)
    distance = np.full(fill.shape, 99.0)
    for y, x in zip(*np.nonzero(dilate(fill, int(width) + 2))):
        distance[y, x] = math.sqrt(((fy - y) ** 2 + (fx - x) ** 2).min())
    out = np.zeros_like(art)
    ink = np.minimum(np.clip(width + 0.5 - distance, 0, 1) * 255, art[..., 3])
    out[..., 3] = ink
    out[fill] = art[fill]
    # Keep the art's own soft step from grey into ink.
    soft = dilate(fill, 1) & ~fill
    out[soft, :3] = np.minimum(art[soft, :3], art[fill, :3].mean(axis=0)) * 0.5
    return out


def flush_arc(fill, solid, luma, width):
    """The disk-silhouette pixels the stripe runs along (nothing but ink between
    them and its fill), ordered from one end of that curved edge to the other."""
    fy, fx = np.nonzero(fill)
    rim = solid & ~erode(solid, 1)
    found = []
    for y, x in zip(*np.nonzero(rim)):
        gap = (fy - y) ** 2 + (fx - x) ** 2
        nearest = int(gap.argmin())
        length = math.sqrt(gap[nearest])
        if length > width + 3:
            continue
        steps = [(y + (fy[nearest] - y) * t, x + (fx[nearest] - x) * t) for t in np.linspace(0, 1, 12)]
        if all(luma[int(round(a)), int(round(b))] < 100 for a, b in steps if math.hypot(a - y, b - x) > 1.2):
            found.append((x, y))
    # Order along the disk by bearing from its centre, cutting at the largest gap.
    ys, xs = np.nonzero(solid)
    cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    found.sort(key=lambda p: math.atan2(p[1] - cy, p[0] - cx))
    gaps = [math.dist(found[i - 1], found[i]) for i in range(len(found))]
    cut = int(np.argmax(gaps))
    arc = found[cut:] + found[:cut]
    # Drop stray pixels separated from the main run.
    runs = [[arc[0]]]
    for point in arc[1:]:
        if math.dist(runs[-1][-1], point) > 4:
            runs.append([])
        runs[-1].append(point)
    return max(runs, key=len)


def build_tletingan(folder_name, stripes, nose_centre):
    folder = f"fightersprites/{folder_name}/untinted_regions"
    art = load(f"{folder}/ur-head.png")
    rgb, alpha = art[..., :3], art[..., 3]
    shape = alpha.shape
    solid = alpha > 100
    depth = silhouette_depth(solid)
    luma = rgb.max(axis=2)
    neutral = (rgb[..., 0] - rgb[..., 2]) < 14
    grid_y, grid_x = np.mgrid[0:shape[0], 0:shape[1]]
    nose = ((grid_x - nose_centre[0]) / 5.2) ** 2 + ((grid_y - nose_centre[1]) / 4.6) ** 2 <= 1
    holes = np.zeros(shape, bool)
    result = {}
    outline = 2.5
    for side, spec in stripes.items():
        area = polygon_mask(shape, spec["polygon"]) & (alpha > 0) & ~nose
        core = area & (neutral | (luma < 60))
        fringe = area & ~core & (luma < 150) & dilate(core, 1)
        # The sprite is rebuilt from the stripe's grey fill, so its black outline
        # is closed, smooth and the same width all round.
        fill = largest_blob(area & neutral & (luma >= 35) & (luma < 110) & (depth > 2.5))
        stripe = outlined_stripe(art, fill, spec["outline"])
        save(f"{folder}/eye-stripe_{side}.png", stripe)
        holes |= dilate(core | fringe, 1) & (alpha > 0) & ~nose
        holes |= dilate(area, 6) & (depth > outline) & (luma < 120) & ~nose  # Stray ink just outside the outline.
        arc = flush_arc(fill, solid, luma, spec["outline"])
        result[side] = {"image": f"{folder}/eye-stripe_{side}.png", "points": spec["points"], "curves": spec["curves"],
                        "outline": spec["outline"],
                        "edge": [[int(x), int(y)] for x, y in arc]}

    cream = solid & ~holes & ~nose & ((rgb[..., 0] - rgb[..., 2]) > 20) & (luma > 110)
    out = shaded_fill(art, holes, cream, solid, depth)
    # The rim: repeat the untouched disk edge's colour profile, depth by depth.
    clear = solid & ~dilate(holes, 2) & ~nose & (depth < 7)
    steps = np.unique(depth[clear])
    profile = np.array([np.median(rgb[clear & (depth == d)], axis=0) for d in steps])
    d = depth[holes]
    edge = np.stack([np.interp(d, steps, profile[:, c]) for c in range(3)], axis=1)
    share = np.clip((5.5 - d) / 2, 0, 1)[:, None]
    out[holes, :3] = out[holes, :3] * (1 - share) + edge * share
    save(f"{folder}/ur-head_noeyes.png", out)
    return {"eyeless": f"{folder}/ur-head_noeyes.png", "eyes": result}


def main():
    spline = {
        "mao-ao:male": build_mao("m", {"left": (106, 64, 132, 74), "right": (142, 64, 156, 74)}),
        "mao-ao:female": build_mao("f", {"left": (101, 65, 129, 77), "right": (141, 64, 155, 74)}),
        "engh-sho:male": build_goggles("m", "snowgoggles_flat"),
        "engh-sho:female": build_goggles("f", "snowgoggles"),
        "omgurku:male": build_omgurku(),
    }
    stripe = {
        # polygon: roughly where each stripe is; outline: its ink width in px;
        # points/curves: the stripe's spine, [root on the disk edge, middle, inner tip]
        "tletingan:male": build_tletingan("tletingan", {
            "left": {"polygon": [(99, 77), (103, 69), (111, 64), (119, 63), (127, 64), (132, 68), (134, 73),
                                 (132, 78), (128, 81), (121, 85), (114, 89), (109, 90), (103, 86), (100, 82)], "outline": 3.4,
                     "points": [[104.6, 79.8], [118.6, 72.5], [133.8, 68.8]], "curves": [0.3, 0.7]},
            "right": {"polygon": [(142, 66), (146, 65), (153, 70), (154, 81), (149, 84), (143, 80), (140, 73)], "outline": 2.8,
                     "points": [[150.0, 74.8], [146.7, 73.5], [143.2, 73.1]], "curves": [0.2, 0.1]},
        }, (138.2, 79.2)),
        "tletingan:female": build_tletingan("tletingan_f", {
            "left": {"polygon": [(103, 81), (106, 74), (113, 69), (121, 67), (129, 68), (134, 71), (136, 76),
                                 (135, 82), (131, 86), (124, 90), (117, 93), (113, 93), (107, 90), (104, 86)], "outline": 3.4,
                     "points": [[108.8, 82.8], [121.9, 77.8], [135.2, 75.4]], "curves": [0.0, 1.5]},
            "right": {"polygon": [(145, 71), (149, 70), (156, 74), (156, 86), (151, 88), (146, 85), (143, 77)], "outline": 2.8,
                     "points": [[152.7, 79.2], [149.4, 77.9], [145.8, 77.7]], "curves": [0.0, 0.1]},
        }, (141, 83)),
    }

    # Dot eyes, measured on the art: (centre x, centre y, half width, half height).
    # The far eye's soft edge touches the beak, so these are recorded rather than detected.
    kenkari = {"left": (119.5, 78, 8, 6.5), "right": (155.8, 79.5, 4.5, 6)}
    mask = {}
    for key, ur, eyes in [
        ("kenkari:male", "fightersprites/kenkari-m/untinted_regions/ur-head.png", kenkari),
        ("kenkari:female", "fightersprites/kenkari-f/untinted_regions/ur-head.png", kenkari),
        ("porakaneki:male", "fightersprites/kenkari-m/untinted_regions/ur-head_porakaneki.png",
         {"left": (116.5, 78.5, 8, 7), "right": (166, 79, 6, 6.5)}),
        ("mashtzarr:male", "fightersprites/mashtzarr-m/untinted_regions/ur-head.png", {"left": (119, 91.5, 7.5, 7)}),
        ("mashtzarr:female", "fightersprites/mashtzarr-f/untinted_regions/ur-head.png", {"left": (119, 91.5, 7.5, 7)}),
    ]:
        mask[key] = {"urHead": ur, "eyes": {side: dict(zip(("cx", "cy", "rx", "ry"), eye)) for side, eye in eyes.items()}}
    # Rakako'an are Kenkari with one eye under a patch.
    for gender, short in (("male", "m"), ("female", "f")):
        base = mask[f"kenkari:{gender}"]
        patch = load(f"cosmetics/appearance/kenkari/woven_eyepatch_rakakoan_{short}.png")[..., 3] > 127
        covered = [side for side, eye in base["eyes"].items() if patch[int(eye["cy"]), int(eye["cx"])]]
        mask[f"rakakoan:{gender}"] = {
            "urHead": base["urHead"],
            "eyepatch": f"cosmetics/appearance/kenkari/woven_eyepatch_rakakoan_{short}.png",
            "coveredEyes": covered,
            "eyes": base["eyes"],
        }

    GEOMETRY.write_text(json.dumps({"canvas": [234, 173], "mask": mask, "spline": spline, "stripe": stripe}, indent=2) + "\n")
    for key, value in spline.items():
        print(key, {side: eye["fitOverlap"] for side, eye in value["eyes"].items()})
    for key, value in mask.items():
        print(key, value["eyes"], value.get("coveredEyes", ""))


if __name__ == "__main__":
    main()
