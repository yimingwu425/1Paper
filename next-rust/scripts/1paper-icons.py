#!/usr/bin/env python3
"""Render the folded-paper 1 from its source geometry. Requires Pillow."""
import io
import json
import runpy
import struct
from pathlib import Path

from PIL import Image, ImageDraw

# Keep the formats and size tables shared with the read-only verifier.
spec = runpy.run_path(str(Path(__file__).with_name("app-icons.py")))
root, out = spec["ROOT"], spec["ICONS"]


def png(image):
    # Materialize 8-bit pixels before normalization, so resampling cannot
    # reintroduce quantization residue or hidden RGB in transparent pixels.
    raw = bytearray(image.tobytes())
    for at in range(3, len(raw), 4):
        if raw[at] < 2:
            raw[at-3:at+1] = bytes(4)
        elif raw[at] >= 254:
            raw[at] = 255
    stream = io.BytesIO()
    Image.frombytes("RGBA", image.size, bytes(raw)).save(stream, format="PNG")
    return stream.getvalue()


def generate():
    # Geometry mirrors desktop/icons/1paper/source.svg. Never overwrite the source.
    image = Image.new("RGBA", (1024, 1024))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((64, 64, 960, 960), 208, fill="#eef5ff")
    for points, color in [
        ([(284, 346), (580, 200), (744, 286), (448, 440), (448, 800), (284, 714)], "#ffffff"),
        ([(448, 440), (744, 286), (744, 458), (598, 534), (598, 800), (448, 800)], "#205cf0"),
        ([(448, 440), (598, 362), (598, 800), (448, 800)], "#4599f5"),
        ([(598, 362), (744, 286), (744, 458), (598, 534)], "#85c6f8"),
    ]:
        draw.polygon(points, fill=color)
    pngs = {size: png(image.resize((size, size), Image.Resampling.LANCZOS)) for size in spec["PNG_SIZES"]}
    files = {f"{size}x{size}.png": raw for size, raw in pngs.items()}
    files.update({"icon.png": pngs[1024], "128x128@2x.png": pngs[256]})

    payload = b"".join(
        struct.pack(">4sI", kind.encode(), len(pngs[size]) + 8) + pngs[size]
        for kind, size in spec["ICNS_ENTRIES"]
    )
    files["icon.icns"] = struct.pack(">4sI", b"icns", len(payload) + 8) + payload

    sizes = spec["ICO_SIZES"]
    ico = bytearray(struct.pack("<HHH", 0, 1, len(sizes)))
    offset = 6 + 16 * len(sizes)
    for size in sizes:
        length = len(pngs[size])
        ico.extend(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, length, offset))
        offset += length
    files["icon.ico"] = bytes(ico) + b"".join(pngs[size] for size in sizes)
    for name, raw in files.items():
        (out / name).write_bytes(raw)
    source = (out / "source.svg").read_bytes()
    (root / "web/public" / spec["WEB_ICON"].lstrip("/")).write_bytes(source)
    files["source.svg"] = source
    manifest = {
        "origin": "Rebuilt 1Paper folded-paper 1; not recovered artwork. Old v2 assets untouched.",
        "source": "source.svg",
        "generator": "../../../scripts/1paper-icons.py",
        "sha256": {name: spec["digest"](raw) for name, raw in sorted(files.items())},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    generate()
