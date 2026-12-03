# 1Paper application icons

The native 1Paper icons and their SHA-256 manifest are in `desktop/icons/1paper/`.
The browser favicon and in-app brand use `web/public/icons/1paper.svg`, a
byte-for-byte copy of the native source SVG. The previous v2 and legacy assets
are retained unchanged.

From `next-rust`, validate the active assets without third-party Python modules:

```sh
python3 scripts/app-icons.py --check
```

The check covers the complete manifest, PNG dimensions and decoded RGBA/alpha,
both PNG aliases, all eleven ICNS and six ICO entries (with payloads identical to
the corresponding PNGs), the active Tauri paths, and the SVG/favicon reference.

To regenerate the current rasters, platform containers and manifest, use a Python
interpreter with Pillow:

```sh
python3 scripts/app-icons.py
```

The generator mirrors the geometry in `source.svg`; update them together when
changing the design. It copies the original SVG to the web directory without
overwriting the source. Raster generation uses Lanczos and normalizes alpha
1 to 0 and 254 to 255, clearing hidden RGB at fully transparent pixels.

The native assembly scripts copy the same verified ICNS. Packaging and macOS
signature checks are separate from the icon integrity check.
