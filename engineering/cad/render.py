"""Lightweight, zero-dependency 2D CAD preview renderer for Visual Supervision.

Uses Shapely 2.x vectorized `contains_xy` + NumPy + stdlib `zlib` PNG encoding
to rasterize any microfluidic chip (including complex micropillar arrays,
curves, and port markers) into a high-contrast annotated PNG in ~50-150 ms
without requiring matplotlib or Pillow.
"""
from __future__ import annotations

import base64
import struct
import zlib
from typing import Any

import numpy as np
import shapely
from shapely.geometry import Polygon
from shapely.ops import unary_union

# Compact 5x7 uppercase/symbol bitmap font for crisp port & scale annotations
_FONT_5X7: dict[str, tuple[str, ...]] = {
    "0": ("01110", "10001", "10011", "10101", "11001", "10001", "01110"),
    "1": ("00100", "01100", "00100", "00100", "00100", "00100", "01110"),
    "2": ("01110", "10001", "00001", "00110", "01000", "10000", "11111"),
    "3": ("11110", "00001", "00001", "01110", "00001", "00001", "11110"),
    "4": ("00010", "00110", "01010", "10010", "11111", "00010", "00010"),
    "5": ("11111", "10000", "11110", "00001", "00001", "10001", "01110"),
    "6": ("00110", "01000", "10000", "11110", "10001", "10001", "01110"),
    "7": ("11111", "00001", "00010", "00100", "01000", "01000", "01000"),
    "8": ("01110", "10001", "10001", "01110", "10001", "10001", "01110"),
    "9": ("01110", "10001", "10001", "01111", "00001", "00010", "01100"),
    "A": ("01110", "10001", "10001", "11111", "10001", "10001", "10001"),
    "B": ("11110", "10001", "10001", "11110", "10001", "10001", "11110"),
    "C": ("01110", "10001", "10000", "10000", "10000", "10001", "01110"),
    "D": ("11100", "10010", "10001", "10001", "10001", "10010", "11100"),
    "E": ("11111", "10000", "10000", "11110", "10000", "10000", "11111"),
    "F": ("11111", "10000", "10000", "11110", "10000", "10000", "10000"),
    "G": ("01110", "10001", "10000", "10111", "10001", "10001", "01110"),
    "H": ("10001", "10001", "10001", "11111", "10001", "10001", "10001"),
    "I": ("01110", "00100", "00100", "00100", "00100", "00100", "01110"),
    "L": ("10000", "10000", "10000", "10000", "10000", "10000", "11111"),
    "M": ("10001", "11011", "10101", "10101", "10001", "10001", "10001"),
    "N": ("10001", "11001", "10101", "10011", "10001", "10001", "10001"),
    "O": ("01110", "10001", "10001", "10001", "10001", "10001", "01110"),
    "P": ("11110", "10001", "10001", "11110", "10000", "10000", "10000"),
    "R": ("11110", "10001", "10001", "11110", "10100", "10010", "10001"),
    "S": ("01111", "10000", "10000", "01110", "00001", "00001", "11110"),
    "T": ("11111", "00100", "00100", "00100", "00100", "00100", "00100"),
    "U": ("10001", "10001", "10001", "10001", "10001", "10001", "01110"),
    "W": ("10001", "10001", "10001", "10101", "10101", "11011", "10001"),
    "X": ("10001", "10001", "01010", "00100", "01010", "10001", "10001"),
    "Y": ("10001", "10001", "01010", "00100", "00100", "00100", "00100"),
    "_": ("00000", "00000", "00000", "00000", "00000", "00000", "11111"),
    "-": ("00000", "00000", "00000", "11111", "00000", "00000", "00000"),
    "=": ("00000", "00000", "11111", "00000", "11111", "00000", "00000"),
    ".": ("00000", "00000", "00000", "00000", "00000", "01100", "01100"),
    ":": ("00000", "01100", "01100", "00000", "01100", "01100", "00000"),
    " ": ("00000", "00000", "00000", "00000", "00000", "00000", "00000"),
}


def _draw_text(img: np.ndarray, x0: int, y0: int, text: str, color: tuple[int, int, int], scale: int = 2) -> None:
    h, w, _ = img.shape
    cx = x0
    for ch in text.upper():
        glyph = _FONT_5X7.get(ch, _FONT_5X7[" "])
        for ry, row in enumerate(glyph):
            for rx, bit in enumerate(row):
                if bit == "1":
                    py0 = y0 + ry * scale
                    px0 = cx + rx * scale
                    if 0 <= py0 < h and 0 <= px0 < w:
                        img[py0 : min(h, py0 + scale), px0 : min(w, px0 + scale)] = color
        cx += 6 * scale


def _draw_circle_ring(
    img: np.ndarray,
    cx: int,
    cy: int,
    radius: int,
    fill: tuple[int, int, int],
    border: tuple[int, int, int],
) -> None:
    h, w, _ = img.shape
    y_min = max(0, cy - radius - 2)
    y_max = min(h, cy + radius + 3)
    x_min = max(0, cx - radius - 2)
    x_max = min(w, cx + radius + 3)
    if y_min >= y_max or x_min >= x_max:
        return
    yy, xx = np.ogrid[y_min:y_max, x_min:x_max]
    d2 = (xx - cx) ** 2 + (yy - cy) ** 2
    sub = img[y_min:y_max, x_min:x_max]
    sub[d2 <= (radius + 2) ** 2] = border
    sub[d2 <= radius ** 2] = fill


def _encode_png(rgb: np.ndarray) -> bytes:
    h, w, _ = rgb.shape
    raw = b"".join(b"\x00" + rgb[y].tobytes() for y in range(h))

    def _chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw, 6)) + _chunk(b"IEND", b"")


def render_preview_png_bytes(
    preview_data: dict[str, Any],
    *,
    width: int = 840,
    height: int = 540,
    channel_height_um: float | None = None,
) -> bytes:
    """Render a high-contrast 2D CAD preview PNG with fluid domain, holes, and port labels."""
    shapes = preview_data.get("shapes") or []
    ports = preview_data.get("ports") or []

    polys: list[Polygon] = []
    layered_polys: list[tuple[Polygon, tuple[int, int, int], float]] = []

    def _hex_to_rgb(hex_color: str | None, default_rgb: tuple[int, int, int]) -> tuple[int, int, int]:
        if not hex_color or not isinstance(hex_color, str):
            return default_rgb
        s = hex_color.strip().lstrip("#")
        if len(s) == 6:
            try:
                return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
            except ValueError:
                pass
        return default_rgb

    has_multilayer = any(sh.get("layer") not in (None, "main") for sh in shapes)
    for sh in shapes:
        ext = sh.get("exterior") or []
        holes = sh.get("holes") or []
        if len(ext) >= 3:
            p = Polygon(ext, holes)
            if not p.is_valid:
                p = p.buffer(0)
            if not p.is_empty:
                polys.append(p)
                kind = str(sh.get("kind") or "fluid").lower()
                rgb = _hex_to_rgb(sh.get("color"), (59, 130, 246))
                alpha = 0.35 if kind == "membrane" else (0.90 if kind == "via" else (0.65 if has_multilayer else 1.0))
                layered_polys.append((p, rgb, alpha))

    img = np.full((height, width, 3), (248, 250, 252), dtype=np.uint8)
    # Subtle engineering grid
    img[::40, :, :] = (232, 238, 246)
    img[:, ::40, :] = (232, 238, 246)

    if not polys:
        _draw_text(img, 24, 24, "EMPTY GEOMETRY", (220, 38, 38), scale=2)
        return _encode_png(img)

    domain = unary_union(polys)
    minx, miny, maxx, maxy = domain.bounds
    span_x = max(maxx - minx, 1.0)
    span_y = max(maxy - miny, 1.0)

    pad_x = 90
    pad_top = 56
    pad_bot = 46
    draw_w = max(width - 2 * pad_x, 100)
    draw_h = max(height - pad_top - pad_bot, 100)
    scale = min(draw_w / span_x, draw_h / span_y)

    cx_world = (minx + maxx) / 2.0
    cy_world = (miny + maxy) / 2.0
    cx_px = width / 2.0
    cy_px = pad_top + draw_h / 2.0

    xs = (np.arange(width, dtype=np.float64) - cx_px) / scale + cx_world
    ys = (cy_px - np.arange(height, dtype=np.float64)) / scale + cy_world
    gx, gy = np.meshgrid(xs, ys)

    if has_multilayer:
        for poly, rgb, alpha in layered_polys:
            shapely.prepare(poly)
            lmask = shapely.contains_xy(poly, gx, gy)
            if not np.any(lmask):
                continue
            col = np.array(rgb, dtype=np.float64)
            img[lmask] = np.clip(img[lmask].astype(np.float64) * (1.0 - alpha) + col * alpha, 0, 255).astype(np.uint8)
            edge = np.zeros_like(lmask)
            edge[1:, :] |= lmask[1:, :] ^ lmask[:-1, :]
            edge[:, 1:] |= lmask[:, 1:] ^ lmask[:, :-1]
            img[edge] = (15, 23, 42)
    else:
        shapely.prepare(domain)
        mask = shapely.contains_xy(domain, gx, gy)
        img[mask] = (59, 130, 246)
        edge = np.zeros_like(mask)
        edge[1:, :] |= mask[1:, :] ^ mask[:-1, :]
        edge[:, 1:] |= mask[:, 1:] ^ mask[:, :-1]
        img[edge] = (15, 23, 42)

    # Draw port markers & labels
    for p in ports:
        name = str(p.get("name") or "port")
        center = p.get("center_um") or [0.0, 0.0]
        px = int(round((float(center[0]) - cx_world) * scale + cx_px))
        py = int(round(cy_px - (float(center[1]) - cy_world) * scale))
        is_out = any(tok in name.lower() for tok in ("out", "waste", "drain", "collect"))
        fill = (239, 68, 68) if is_out else (16, 185, 129)
        _draw_circle_ring(img, px, py, radius=6, fill=fill, border=(255, 255, 255))
        lbl = name[:12]
        tx = max(6, min(width - len(lbl) * 12 - 6, px - (len(lbl) * 6)))
        ty = max(44, py - 24) if py > 72 else min(height - 20, py + 12)
        # White halo behind text
        img[max(0, ty - 2) : min(height, ty + 16), max(0, tx - 3) : min(width, tx + len(lbl) * 12 + 3)] = (255, 255, 255)
        _draw_text(img, tx, ty, lbl, (15, 23, 42), scale=2)

    # Header bar with real physical dimensions & port count
    h_str = f" H={int(round(channel_height_um))}UM" if channel_height_um else ""
    header = f"SPAN {int(round(span_x))}X{int(round(span_y))}UM{h_str} PORTS:{len(ports)} REGIONS:{len(polys)}"
    img[0:32, :] = (15, 23, 42)
    _draw_text(img, 14, 9, header, (241, 245, 249), scale=2)

    return _encode_png(img)


def render_preview_png_b64(
    preview_data: dict[str, Any],
    *,
    width: int = 840,
    height: int = 540,
    channel_height_um: float | None = None,
) -> str:
    return base64.b64encode(
        render_preview_png_bytes(
            preview_data,
            width=width,
            height=height,
            channel_height_um=channel_height_um,
        )
    ).decode("ascii")
