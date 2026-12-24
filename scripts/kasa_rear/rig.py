#!/usr/bin/env python3
"""Old Highlands Kasa rear sprites, posed by a 4-joint / 5-bone rig.

Edit the joint positions in bones.json (pixels in each output PNG), then run
`python3 scripts/kasa_rear/rig.py` from anywhere. Pass --overlay FILE to also
write a sheet with the bones drawn over every result.
Joints: P peak, L left corner, R right corner, B bottom of the centre seam.
Bones follow the five black outlines of source.png (the authored Kenkari male art).
"""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
HATS = HERE.parents[1] / 'docs/assets/cosmetics/clothes/hat'
BONES = [('P', 'L'), ('P', 'R'), ('P', 'B'), ('L', 'B'), ('B', 'R')]
SS = 4  # supersampling


RING = ['P', 'R', 'B', 'L']                 # outline joints, clockwise on screen
FACES = [('P', 'B', 'L'), ('P', 'R', 'B')]  # the two panels either side of the centre seam
MARGIN = 16                                 # source px outside the bones that carries the outline


def mesh(joints, margin):
    """Triangles for one pose: both faces, then a strip outside each outline bone."""
    v = {k: np.array(joints[k], float) for k in RING}

    def normal(a, b):
        e = v[b] - v[a]
        return np.array([e[1], -e[0]]) / np.linalg.norm(e)

    outer = {}
    for i, k in enumerate(RING):
        n1, n2 = normal(RING[i - 1], k), normal(k, RING[(i + 1) % 4])
        outer[k] = v[k] + margin * (n1 + n2) / (1 + n1 @ n2)  # mitred corner
    tris = [[v[a], v[b], v[c]] for a, b, c in FACES]
    for i, a in enumerate(RING):
        b = RING[(i + 1) % 4]
        tris += [[v[a], v[b], outer[b]], [v[a], outer[b], outer[a]]]
    return tris


def pose(source, bind, joints, size, stroke):
    """Draw source.png through the mesh: each posed triangle samples its bind triangle."""
    w, h = size
    src = np.array(source).astype(float) / 255
    src[..., :3] *= src[..., 3:]
    ys, xs = np.mgrid[0:h * SS, 0:w * SS]
    pts = np.stack([(xs + .5) / SS, (ys + .5) / SS], -1)
    at_src = np.full(pts.shape, -10.0)
    for to, frm in zip(mesh(joints, MARGIN * stroke), mesh(bind, MARGIN)):
        inv = np.linalg.inv(np.column_stack([to[1] - to[0], to[2] - to[0]]))
        uv = (pts - to[0]) @ inv.T
        inside = (uv[..., 0] >= -1e-9) & (uv[..., 1] >= -1e-9) & (uv.sum(-1) <= 1 + 1e-9)
        at_src[inside] = (frm[0] + uv @ np.column_stack([frm[1] - frm[0], frm[2] - frm[0]]).T)[inside]
    at_src -= .5
    ix, iy = np.floor(at_src[..., 0]).astype(int), np.floor(at_src[..., 1]).astype(int)
    fx, fy = (at_src[..., 0] - ix)[..., None], (at_src[..., 1] - iy)[..., None]

    def sample(i, j):
        ok = (i >= 0) & (i < source.width) & (j >= 0) & (j < source.height)
        return src[np.clip(j, 0, source.height - 1), np.clip(i, 0, source.width - 1)] * ok[..., None]

    out = (sample(ix, iy) * (1 - fx) * (1 - fy) + sample(ix + 1, iy) * fx * (1 - fy)
           + sample(ix, iy + 1) * (1 - fx) * fy + sample(ix + 1, iy + 1) * fx * fy)
    out = out.reshape(h, SS, w, SS, 4).mean((1, 3))
    out[..., :3] = np.divide(out[..., :3], out[..., 3:], out=np.zeros_like(out[..., :3]), where=out[..., 3:] > 0)
    return Image.fromarray((out * 255 + .5).astype(np.uint8), 'RGBA')


def main():
    data = json.loads((HERE / 'bones.json').read_text())
    source = Image.open(HERE / 'source.png').convert('RGBA')
    panels = []
    for name, sprite in data['sprites'].items():
        image = pose(source, data['bind'], sprite['joints'], sprite['size'], sprite['stroke'])
        image.save(HATS / name)
        panels.append((name, image, sprite['joints']))
    if '--overlay' in sys.argv:
        k = 4
        sheet = Image.new('RGB', (236 * k * 3, 173 * k * 2), 'white')
        for n, (name, image, joints) in enumerate(panels):
            card = Image.new('RGBA', (236, 173), 'white')
            card.alpha_composite(image)
            card = card.resize((236 * k, 173 * k))
            d = ImageDraw.Draw(card)
            for a, b in BONES:
                d.line([tuple(np.array(joints[a]) * k), tuple(np.array(joints[b]) * k)], fill=(0, 220, 255), width=4)
            for key, (x, y) in joints.items():
                d.ellipse([x * k - 9, y * k - 9, x * k + 9, y * k + 9], fill=(230, 0, 120))
                d.text((x * k + 12, y * k - 6), key, fill=(0, 0, 0))
            d.text((8, 8), name, fill=(0, 0, 0))
            sheet.paste(card, ((n % 3) * 236 * k, (n // 3) * 173 * k))
        sheet.resize((sheet.width // 2, sheet.height // 2)).save(sys.argv[sys.argv.index('--overlay') + 1])


if __name__ == '__main__':
    main()
