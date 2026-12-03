#!/usr/bin/env python3
"""Check the active 1Paper assets (stdlib only), or regenerate them with Pillow."""
import argparse
import hashlib
import json
from html.parser import HTMLParser
from pathlib import Path
import plistlib
import runpy
import struct
from xml.etree import ElementTree
import zlib

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "desktop/icons/1paper"
WEB_ICON = "/icons/1paper.svg"
PNG_SIZES = (16, 32, 48, 64, 128, 256, 512, 1024)
ICNS_ENTRIES = (
    ("icp4", 16), ("icp5", 32), ("icp6", 64), ("ic07", 128),
    ("ic08", 256), ("ic09", 512), ("ic10", 1024), ("ic11", 32),
    ("ic12", 64), ("ic13", 256), ("ic14", 512),
)
ICO_SIZES = (16, 32, 48, 64, 128, 256)
BUNDLE_ICONS = ["icon.png", "32x32.png", "128x128.png", "128x128@2x.png", "icon.icns", "icon.ico"]


def png_size(raw):
    assert raw[:8] == b"\x89PNG\r\n\x1a\n", "Not a PNG"
    assert raw[8:16] == struct.pack(">I4s", 13, b"IHDR"), "Invalid PNG header"
    width, height, depth, color = struct.unpack(">IIBB", raw[16:26])
    assert depth == 8 and color == 6, "Expected 8-bit RGBA PNG"
    return width, height


def png_alphas(raw):
    """Decode PNG filters with stdlib only to catch transparent-edge residues."""
    width, height = png_size(raw)
    assert raw[26:29] == bytes(3), "Expected standard non-interlaced PNG"
    chunks, at, ended = [], 8, False
    while at < len(raw):
        length = struct.unpack(">I", raw[at:at+4])[0]
        end = at + length + 12
        assert end <= len(raw), "Truncated PNG chunk"
        kind = raw[at+4:at+8]
        assert zlib.crc32(raw[at+4:end-4]) == struct.unpack(">I", raw[end-4:end])[0], "Bad PNG chunk CRC"
        if kind == b"IDAT":
            chunks.append(raw[at+8:end-4])
        at = end
        if kind == b"IEND":
            ended = length == 0
            break
    assert ended and at == len(raw), "Missing PNG end or trailing data"
    stream = zlib.decompressobj()
    scan = stream.decompress(b"".join(chunks))
    assert stream.eof and not stream.unused_data, "Invalid PNG zlib stream"
    stride = width * 4
    offset, previous = 0, bytearray(stride)
    assert len(scan) == height * (stride + 1)
    alphas = set()
    for _ in range(height):
        method = scan[offset]
        row = bytearray(scan[offset + 1:offset + 1 + stride])
        assert method in range(5)
        for i in range(stride):
            left = row[i - 4] if i >= 4 else 0
            above = previous[i]
            corner = previous[i - 4] if i >= 4 else 0
            if method == 1:
                predictor = left
            elif method == 2:
                predictor = above
            elif method == 3:
                predictor = (left + above) // 2
            elif method == 4:
                p = left + above - corner
                a, b, c = abs(p - left), abs(p - above), abs(p - corner)
                predictor = left if a <= b and a <= c else (above if b <= c else corner)
            else:
                predictor = 0
            row[i] = (row[i] + predictor) & 255
        for i in range(0, stride, 4):
            assert row[i + 3] != 0 or row[i:i + 3] == b"\x00\x00\x00", "Hidden RGB in transparent pixel"
        alphas.update(row[3::4])
        previous, offset = row, offset + stride + 1
    return alphas


def digest(data):
    return hashlib.sha256(data).hexdigest()


class FaviconParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.icons = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "link" and "icon" in (attrs.get("rel") or "").lower().split():
            self.icons.append((attrs.get("href"), attrs.get("type")))


def check():
    expected_files = {f"{size}x{size}.png" for size in PNG_SIZES} | set(BUNDLE_ICONS) | {"source.svg"}
    manifest = json.loads((ICONS / "manifest.json").read_text())
    assert manifest["source"] == "source.svg"
    assert (ICONS / manifest["generator"]).resolve() == ROOT / "scripts/1paper-icons.py"
    assert set(manifest["sha256"]) == expected_files, "Missing or unexpected manifest entries"
    assert {p.name for p in ICONS.iterdir() if p.name != ".DS_Store"} == expected_files | {"manifest.json"}, "Untracked icon assets"
    assets = {name: (ICONS / name).read_bytes() for name in expected_files}
    for name, raw in assets.items():
        assert digest(raw) == manifest["sha256"][name], f"SHA-256 mismatch: {name}"

    pngs = {size: assets[f"{size}x{size}.png"] for size in PNG_SIZES}
    for size, raw in pngs.items():
        assert png_size(raw) == (size, size), f"PNG dimensions: {size}"
        alphas = png_alphas(raw)
        assert {0, 255} <= alphas and not {1, 254} & alphas, f"Alpha quantization residue: {size}"
    assert assets["icon.png"] == pngs[1024]
    assert assets["128x128@2x.png"] == pngs[256]

    icns = assets["icon.icns"]
    assert icns[:8] == struct.pack(">4sI", b"icns", len(icns)), "Invalid ICNS header"
    at = 8
    for kind, size in ICNS_ENTRIES:
        raw = pngs[size]
        end = at + 8 + len(raw)
        assert icns[at:end] == struct.pack(">4sI", kind.encode(), 8 + len(raw)) + raw, kind
        at = end
    assert at == len(icns), "Unexpected ICNS data"

    ico = assets["icon.ico"]
    assert ico[:6] == struct.pack("<HHH", 0, 1, len(ICO_SIZES)), "Invalid ICO header"
    at = 6 + 16 * len(ICO_SIZES)
    for i, size in enumerate(ICO_SIZES):
        start = 6 + i * 16
        raw = pngs[size]
        assert ico[start:start+16] == struct.pack(
            "<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(raw), at
        ), f"Invalid ICO directory entry: {size}"
        assert ico[at:at+len(raw)] == raw, f"Invalid ICO payload: {size}"
        at += len(raw)
    assert at == len(ico), "Unexpected ICO data"

    config = json.loads((ROOT / "desktop/tauri.conf.json").read_text())
    paths = config["bundle"]["icon"]
    assert len(paths) == len(BUNDLE_ICONS) and set(paths) == {
        f"icons/1paper/{name}" for name in BUNDLE_ICONS
    }, "Tauri must use only the active 1Paper bundle icons"
    with (ROOT / "desktop/bundle/Info.plist").open("rb") as file:
        plist = plistlib.load(file)
    assert plist["CFBundleIconFile"] == "icon.icns"
    assert plist["CFBundleIdentifier"] == config["identifier"], "macOS bundle identifier mismatch"
    assert plist["LSMinimumSystemVersion"] == config["bundle"]["macOS"]["minimumSystemVersion"], "macOS minimum version mismatch"

    svg = assets["source.svg"]
    assert ElementTree.fromstring(svg).tag == "{http://www.w3.org/2000/svg}svg"
    assert (ROOT / "web/public" / WEB_ICON.lstrip("/")).read_bytes() == svg, "Web SVG differs from source"
    favicon = FaviconParser()
    favicon.feed((ROOT / "web/index.html").read_text())
    assert favicon.icons == [(WEB_ICON, "image/svg+xml")], "Incorrect favicon"
    print("PASS: 1Paper icon SHA-256, RGBA sizes/clean alpha, 11 ICNS entries, 6 ICO entries, Tauri paths and SVG favicon.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Read-only validation; no Pillow needed.")
    args = parser.parse_args()
    if not __debug__:
        parser.error("Run without Python optimization so integrity assertions are active.")
    if not args.check:
        runpy.run_path(str(ROOT / "scripts/1paper-icons.py"), run_name="__main__")
    check()


if __name__ == "__main__":
    main()
