#!/usr/bin/env python3
"""Rebuilt 1Paper folded-paper 1, not recovered artwork. Requires Pillow.
Geometry mirrors desktop/icons/1paper/source.svg; old v2 assets remain untouched.
"""
from pathlib import Path
from PIL import Image, ImageDraw
root = Path(__file__).resolve().parents[1]
out = root / 'desktop/icons/1paper'
im = Image.new('RGBA', (1024, 1024))
d = ImageDraw.Draw(im)
d.rounded_rectangle((64,64,960,960),208,fill='#eef5ff')
for points,color in [([(284,346),(580,200),(744,286),(448,440),(448,800),(284,714)],'#ffffff'), ([(448,440),(744,286),(744,458),(598,534),(598,800),(448,800)],'#205cf0'), ([(448,440),(598,362),(598,800),(448,800)],'#4599f5'), ([(598,362),(744,286),(744,458),(598,534)],'#85c6f8')]:
 d.polygon(points, fill=color)
for size in (16,32,64,128,256,512,1024):
 im.resize((size,size), Image.Resampling.LANCZOS).save(out/f'{size}x{size}.png')
im.save(out/'icon.png')
im.resize((256,256),Image.Resampling.LANCZOS).save(out/'128x128@2x.png')
im.save(out/'icon.icns'); im.save(out/'icon.ico', sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])
