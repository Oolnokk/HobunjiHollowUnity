#!/usr/bin/env python3
"""Bakes the tool sprites the game loads from their keyed masters.

Edit docs/assets/toolsprites/keyed/**.png (wood and grips painted in the keys of
docs/js/tool-material-keys.js), then run this. Default shades come from that
module; scripts/test-tool-material-art.js checks the two stay in step.
"""
import json
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
MASTERS = ROOT / 'docs/assets/toolsprites/keyed'
DUMP = ("const vm=require('vm'),w={};vm.runInNewContext(require('fs').readFileSync('docs/js/tool-material-keys.js','utf8'),{window:w});"
        "console.log(JSON.stringify({keys:w.ToolMaterials.KEYS,sprites:w.ToolMaterials.SPRITES}))")


def rgb(hex_color):
    return np.array([int(hex_color[i:i + 2], 16) for i in (1, 3, 5)], float)


def main():
    info = json.loads(subprocess.check_output(['node', '-e', DUMP], cwd=ROOT))
    for master in sorted(MASTERS.rglob('*.png')):
        source = np.array(Image.open(master).convert('RGBA'))
        baked = source.copy()
        for material, shade in info['sprites'][master.stem].items():
            key = rgb(info['keys'][material])
            red = source[..., 0].astype(float)
            level = red / key.max()
            match = ((source[..., 3] > 0) & (red >= 24)
                     & (np.abs(source[..., 1] - key[1] * level) <= 2.5)
                     & (np.abs(source[..., 2] - key[2] * level) <= 2.5))
            baked[..., :3][match] = np.clip(np.floor(rgb(shade['hex']) * level[match][:, None] + .5), 0, 255)
        Image.fromarray(baked).save(MASTERS.parent / master.relative_to(MASTERS), optimize=True)


if __name__ == '__main__':
    main()
