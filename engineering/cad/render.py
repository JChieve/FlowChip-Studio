"""Lightweight, zero-dependency 2D CAD preview renderer for Visual Supervision.

Uses Shapely 2.x vectorized `contains_xy` + NumPy + stdlib `zlib` PNG encoding
to rasterize any microfluidic chip (including complex micropillar arrays,
curves, and port markers) into a high-contrast annotated PNG in ~50-150 ms
without requiring matplotlib or Pillow.
"""
from __future__ import annotations

import base64
import math
import struct
import zlib
from typing import Any

import numpy as np
import shapely
from shapely.geometry import Polygon, box as shapely_box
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
    "J": ("00111", "00010", "00010", "00010", "10010", "10010", "01100"),
    "K": ("10001", "10010", "10100", "11000", "10100", "10010", "10001"),
    "L": ("10000", "10000", "10000", "10000", "10000", "10000", "11111"),
    "M": ("10001", "11011", "10101", "10101", "10001", "10001", "10001"),
    "N": ("10001", "11001", "10101", "10011", "10001", "10001", "10001"),
    "O": ("01110", "10001", "10001", "10001", "10001", "10001", "01110"),
    "P": ("11110", "10001", "10001", "11110", "10000", "10000", "10000"),
    "Q": ("01110", "10001", "10001", "10001", "10101", "10010", "01101"),
    "R": ("11110", "10001", "10001", "11110", "10100", "10010", "10001"),
    "S": ("01111", "10000", "10000", "01110", "00001", "00001", "11110"),
    "T": ("11111", "00100", "00100", "00100", "00100", "00100", "00100"),
    "U": ("10001", "10001", "10001", "10001", "10001", "10001", "01110"),
    "V": ("10001", "10001", "10001", "10001", "10001", "01010", "00100"),
    "W": ("10001", "10001", "10001", "10101", "10101", "11011", "10001"),
    "X": ("10001", "10001", "01010", "00100", "01010", "10001", "10001"),
    "Y": ("10001", "10001", "01010", "00100", "00100", "00100", "00100"),
    "Z": ("11111", "00001", "00010", "00100", "01000", "10000", "11111"),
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


def _draw_line(
    img: np.ndarray,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    color: tuple[int, int, int],
    thickness: int = 1,
) -> None:
    h, w, _ = img.shape
    steps = max(abs(x1 - x0), abs(y1 - y0), 1)
    xs = np.round(np.linspace(x0, x1, steps + 1)).astype(np.int32)
    ys = np.round(np.linspace(y0, y1, steps + 1)).astype(np.int32)
    r = max(0, thickness - 1)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            px = xs + dx
            py = ys + dy
            valid = (px >= 0) & (px < w) & (py >= 0) & (py < h)
            img[py[valid], px[valid]] = color


def _draw_annotations(
    img: np.ndarray,
    annotations: list[dict[str, Any]],
    cx_world: float,
    cy_world: float,
    cx_px: float,
    cy_px: float,
    scale: float,
) -> None:
    h, w, _ = img.shape
    col = (217, 119, 6)  # crisp amber for non-fluid engineering annotations

    def to_px(wx: float, wy: float) -> tuple[int, int]:
        return (
            int(round((wx - cx_world) * scale + cx_px)),
            int(round(cy_px - (wy - cy_world) * scale)),
        )

    for ann in annotations:
        if ann.get("recommended") is False:
            continue
        kind = ann.get("kind")
        raw_lbl = str(ann.get("label") or "").replace("μm", "um").replace("°", "deg")
        # _FONT_5X7 only has ASCII glyphs — strip CJK chars so white pill boxes stay compact & readable in vision PNGs
        ascii_lbl = "".join(ch for ch in raw_lbl if ch.upper() in _FONT_5X7 or ch == " ").strip()
        if not ascii_lbl:
            val_um = ann.get("length_um") or ann.get("value_um")
            val_deg = ann.get("value_deg")
            ascii_lbl = f"{val_um:g}um" if val_um else (f"{val_deg:g}deg" if val_deg else "")
        lbl = " ".join(ascii_lbl.split())[:18]
        if kind in ("linear", "dim"):
            p1 = ann.get("p1") or [0.0, 0.0]
            p2 = ann.get("p2") or [0.0, 0.0]
            x1, y1 = float(p1[0]), float(p1[1])
            x2, y2 = float(p2[0]), float(p2[1])
            off = float(ann.get("offset") or 0.0)
            dx, dy = x2 - x1, y2 - y1
            L = (dx * dx + dy * dy) ** 0.5 or 1.0
            nx, ny = -dy / L, dx / L
            ax1, ay1 = x1 + nx * off, y1 + ny * off
            ax2, ay2 = x2 + nx * off, y2 + ny * off
            px1, py1 = to_px(ax1, ay1)
            px2, py2 = to_px(ax2, ay2)
            if (max(px1, px2) < 0 or min(px1, px2) >= w or max(py1, py2) < 32 or min(py1, py2) >= h):
                continue
            if abs(off) > 1e-3:
                ox1, oy1 = to_px(x1, y1)
                ox2, oy2 = to_px(x2, y2)
                _draw_line(img, ox1, oy1, px1, py1, col, thickness=1)
                _draw_line(img, ox2, oy2, px2, py2, col, thickness=1)
            _draw_line(img, px1, py1, px2, py2, col, thickness=2)
            _draw_circle_ring(img, px1, py1, radius=2, fill=col, border=(255, 255, 255))
            _draw_circle_ring(img, px2, py2, radius=2, fill=col, border=(255, 255, 255))
            if lbl:
                mx = max(6, min(w - len(lbl) * 12 - 6, (px1 + px2) // 2 - len(lbl) * 6))
                my = max(38, min(h - 18, (py1 + py2) // 2 - 18))
                img[max(32, my - 2) : min(h, my + 16), max(0, mx - 3) : min(w, mx + len(lbl) * 12 + 3)] = (255, 255, 255)
                _draw_text(img, mx, my, lbl, col, scale=2)
        elif kind == "angle":
            v = ann.get("vertex") or [0.0, 0.0]
            p1 = ann.get("p1") or [0.0, 0.0]
            p2 = ann.get("p2") or [0.0, 0.0]
            vx, vy = to_px(float(v[0]), float(v[1]))
            if not (0 <= vx < w and 32 <= vy < h):
                continue
            px1, py1 = to_px(float(p1[0]), float(p1[1]))
            px2, py2 = to_px(float(p2[0]), float(p2[1]))
            _draw_line(img, vx, vy, px1, py1, col, thickness=1)
            _draw_line(img, vx, vy, px2, py2, col, thickness=1)
            if lbl:
                mx = max(6, min(w - len(lbl) * 12 - 6, vx + 8))
                my = max(38, min(h - 18, vy - 18))
                img[max(32, my - 2) : min(h, my + 16), max(0, mx - 3) : min(w, mx + len(lbl) * 12 + 3)] = (255, 255, 255)
                _draw_text(img, mx, my, lbl, col, scale=2)


def _nice_step_um(span_um: float, target_ticks: int = 6) -> float:
    raw = max(float(span_um) / max(target_ticks, 1), 1e-3)
    exp = math.floor(math.log10(raw))
    base = 10.0 ** exp
    for m in (1.0, 2.0, 2.5, 5.0, 10.0):
        cand = m * base
        if cand >= raw * (1.0 - 1e-9):
            return cand
    return 10.0 * base


def _format_um_label(val: float) -> str:
    if abs(val - round(val)) < 1e-3:
        return f"{int(round(val))}UM"
    return f"{val:.1f}UM"


def _draw_physical_grid(
    img: np.ndarray,
    cx_world: float,
    cy_world: float,
    cx_px: float,
    cy_px: float,
    scale: float,
    pad_left: int,
    pad_top: int,
    pad_bot: int,
) -> float:
    """Draw subtle physical coordinate grid lines inside the plot viewport and return grid step."""
    h, w, _ = img.shape
    x_left = (float(pad_left) - cx_px) / scale + cx_world
    x_right = (float(w) - cx_px) / scale + cx_world
    y_top = (cy_px - float(pad_top)) / scale + cy_world
    y_bot = (cy_px - float(h - pad_bot)) / scale + cy_world

    step = _nice_step_um(max(x_right - x_left, y_top - y_bot), target_ticks=7)
    grid_col = (229, 236, 245)

    kx0 = int(math.ceil(x_left / step))
    kx1 = int(math.floor(x_right / step))
    if kx1 - kx0 <= 200:
        for k in range(kx0, kx1 + 1):
            px = int(round((k * step - cx_world) * scale + cx_px))
            if pad_left <= px < w - 8:
                img[pad_top : h - pad_bot, px] = grid_col

    ky0 = int(math.ceil(y_bot / step))
    ky1 = int(math.floor(y_top / step))
    if ky1 - ky0 <= 200:
        for k in range(ky0, ky1 + 1):
            py = int(round(cy_px - (k * step - cy_world) * scale))
            if pad_top <= py < h - pad_bot:
                img[py, pad_left : w - 8] = grid_col
    return step


def _draw_axes_and_scale_bar(
    img: np.ndarray,
    cx_world: float,
    cy_world: float,
    cx_px: float,
    cy_px: float,
    scale: float,
    step: float,
    pad_left: int,
    pad_top: int,
    pad_bot: int,
) -> None:
    """Draw clean ruler gutters, X/Y physical ticks, and physical scale bar ABOVE fluid rasterization."""
    h, w, _ = img.shape
    bg = (248, 250, 252)
    border_col = (203, 213, 225)
    tick_col = (71, 85, 105)

    # Clean axis gutters so zoomed fluid never bleeds over coordinate labels
    img[pad_top:h, 0:pad_left] = bg
    img[h - pad_bot : h, :] = bg
    img[pad_top : h - pad_bot, pad_left] = border_col
    img[h - pad_bot, pad_left:w] = border_col

    x_left = (float(pad_left) - cx_px) / scale + cx_world
    x_right = (float(w) - cx_px) / scale + cx_world
    y_top = (cy_px - float(pad_top)) / scale + cy_world
    y_bot = (cy_px - float(h - pad_bot)) / scale + cy_world

    # Bottom X ticks
    kx0 = int(math.ceil(x_left / step))
    kx1 = int(math.floor(x_right / step))
    last_lbl_x = -999
    if kx1 - kx0 <= 200:
        for k in range(kx0, kx1 + 1):
            wx = k * step
            px = int(round((wx - cx_world) * scale + cx_px))
            if pad_left + 4 <= px < w - 180:
                img[h - pad_bot : min(h, h - pad_bot + 5), px] = tick_col
                if px - last_lbl_x >= 84:
                    lbl = f"{int(round(wx))}" if abs(wx - round(wx)) < 1e-3 else f"{wx:.1f}"
                    tx = max(pad_left + 2, min(w - 185, px - len(lbl) * 3))
                    _draw_text(img, tx, h - pad_bot + 8, lbl, tick_col, scale=1)
                    last_lbl_x = px

    # Left Y ticks (right-aligned inside pad_left gutter)
    ky0 = int(math.ceil(y_bot / step))
    ky1 = int(math.floor(y_top / step))
    last_lbl_y = -999
    if ky1 - ky0 <= 200:
        for k in range(ky0, ky1 + 1):
            wy = k * step
            py = int(round(cy_px - (wy - cy_world) * scale))
            if pad_top + 8 <= py < h - pad_bot - 6:
                img[py, max(0, pad_left - 5) : pad_left + 1] = tick_col
                if abs(py - last_lbl_y) >= 34:
                    lbl = f"{int(round(wy))}" if abs(wy - round(wy)) < 1e-3 else f"{wy:.1f}"
                    tx = max(2, pad_left - 8 - len(lbl) * 6)
                    _draw_text(img, tx, max(pad_top + 2, py - 3), lbl, tick_col, scale=1)
                    last_lbl_y = py

    # Exact physical scale bar in bottom-right corner (never clamps length without adjusting bar_um)
    target_um = 110.0 / max(scale, 1e-9)
    exp = math.floor(math.log10(max(target_um, 1e-6)))
    best_um = 10.0 ** exp
    best_dist = float("inf")
    for e in (exp - 1, exp, exp + 1):
        b = 10.0 ** e
        for m in (1.0, 2.0, 5.0):
            cand = m * b
            px_len = cand * scale
            if 36.0 <= px_len <= 160.0:
                d = abs(px_len - 105.0)
                if d < best_dist:
                    best_dist = d
                    best_um = cand
    bar_px = max(12, min(168, int(round(best_um * scale))))
    bx1 = w - 16
    bx0 = max(pad_left + 8, bx1 - bar_px)
    by = h - 10
    lbl = _format_um_label(best_um)
    img[by - 2 : by, bx0:bx1] = (15, 23, 42)
    img[by - 5 : by + 1, bx0 : bx0 + 2] = (15, 23, 42)
    img[by - 5 : by + 1, bx1 - 2 : bx1] = (15, 23, 42)
    _draw_text(img, max(bx0, (bx0 + bx1) // 2 - len(lbl) * 3), by - 13, lbl, (15, 23, 42), scale=1)


def _render_window(
    preview_data: dict[str, Any],
    *,
    width: int = 1200,
    height: int = 780,
    channel_height_um: float | None = None,
    window_bounds: tuple[float, float, float, float] | None = None,
    title_prefix: str = "SPAN",
) -> bytes:
    """Render a high-contrast 2D CAD preview PNG with true physical coordinate axes & scale bar."""
    shapes = preview_data.get("shapes") or []
    ports = preview_data.get("ports") or []
    annotations = preview_data.get("annotations") or []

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

    if not polys:
        _draw_text(img, 24, 24, "EMPTY GEOMETRY", (220, 38, 38), scale=2)
        return _encode_png(img)

    domain = unary_union(polys)
    minx, miny, maxx, maxy = window_bounds if window_bounds is not None else domain.bounds
    span_x = max(maxx - minx, 1.0)
    span_y = max(maxy - miny, 1.0)

    pad_left = 68
    pad_right = 56 if window_bounds is None else 36
    pad_top = 48
    pad_bot = 36
    draw_w = max(width - pad_left - pad_right, 100)
    draw_h = max(height - pad_top - pad_bot, 100)
    scale = min(draw_w / span_x, draw_h / span_y)

    cx_world = (minx + maxx) / 2.0
    cy_world = (miny + maxy) / 2.0
    cx_px = pad_left + draw_w / 2.0
    cy_px = pad_top + draw_h / 2.0

    grid_step = _draw_physical_grid(img, cx_world, cy_world, cx_px, cy_px, scale, pad_left, pad_top, pad_bot)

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

    _draw_axes_and_scale_bar(img, cx_world, cy_world, cx_px, cy_px, scale, grid_step, pad_left, pad_top, pad_bot)

    if annotations:
        _draw_annotations(img, annotations, cx_world, cy_world, cx_px, cy_px, scale)

    # Draw port markers & labels (only those inside the current viewport)
    for p in ports:
        name = str(p.get("name") or "port")
        center = p.get("center_um") or [0.0, 0.0]
        px = int(round((float(center[0]) - cx_world) * scale + cx_px))
        py = int(round(cy_px - (float(center[1]) - cy_world) * scale))
        if not (0 <= px < width and 32 <= py < height):
            continue
        is_out = any(tok in name.lower() for tok in ("out", "waste", "drain", "collect"))
        fill = (239, 68, 68) if is_out else (16, 185, 129)
        _draw_circle_ring(img, px, py, radius=6, fill=fill, border=(255, 255, 255))
        lbl = name[:12]
        tx = max(6, min(width - len(lbl) * 12 - 6, px - (len(lbl) * 6)))
        ty = max(44, py - 24) if py > 72 else min(height - 20, py + 12)
        img[max(0, ty - 2) : min(height, ty + 16), max(0, tx - 3) : min(width, tx + len(lbl) * 12 + 3)] = (255, 255, 255)
        _draw_text(img, tx, ty, lbl, (15, 23, 42), scale=2)

    h_str = f" H={int(round(channel_height_um))}UM" if channel_height_um else ""
    header = f"{title_prefix} {int(round(span_x))}X{int(round(span_y))}UM{h_str} PORTS:{len(ports)} REGIONS:{len(polys)}"
    img[0:32, :] = (15, 23, 42)
    _draw_text(img, 14, 9, header, (241, 245, 249), scale=2)

    return _encode_png(img)


def render_preview_png_bytes(
    preview_data: dict[str, Any],
    *,
    width: int = 1200,
    height: int = 780,
    channel_height_um: float | None = None,
) -> bytes:
    """Render a high-contrast 2D CAD preview PNG with fluid domain, holes, annotations, and port labels."""
    return _render_window(
        preview_data,
        width=width,
        height=height,
        channel_height_um=channel_height_um,
        window_bounds=None,
        title_prefix="SPAN",
    )


def _pick_zoom_bounds(preview_data: dict[str, Any]) -> tuple[float, float, float, float] | None:
    """Automatically select a high-detail micro-feature zoom window for cross-scale visual inspection."""
    shapes = preview_data.get("shapes") or []
    annotations = preview_data.get("annotations") or []
    all_pts: list[tuple[float, float]] = []
    hole_boxes: list[tuple[float, float, float, float, float]] = []

    for sh in shapes:
        ext = sh.get("exterior") or []
        all_pts.extend((float(p[0]), float(p[1])) for p in ext)
        for h in sh.get("holes") or []:
            if len(h) >= 3:
                xs = [float(p[0]) for p in h]
                ys = [float(p[1]) for p in h]
                hx0, hx1, hy0, hy1 = min(xs), max(xs), min(ys), max(ys)
                hole_boxes.append((hx0, hy0, hx1, hy1, max(hx1 - hx0, hy1 - hy0)))

    if not all_pts:
        return None
    g_minx = min(p[0] for p in all_pts)
    g_maxx = max(p[0] for p in all_pts)
    g_miny = min(p[1] for p in all_pts)
    g_maxy = max(p[1] for p in all_pts)
    g_span = max(g_maxx - g_minx, g_maxy - g_miny, 1.0)
    if g_span < 1200.0:
        return None

    # Priority 1: recommended micro-feature annotations (exclude macro span & optional stage dims)
    if annotations:
        axs: list[float] = []
        ays: list[float] = []
        for ann in annotations:
            if ann.get("recommended") is False or ann.get("category") == "macro":
                continue
            for k in ("p1", "p2", "vertex"):
                pt = ann.get(k)
                if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                    axs.append(float(pt[0]))
                    ays.append(float(pt[1]))
        if axs and ays:
            ax0, ax1, ay0, ay1 = min(axs), max(axs), min(ays), max(ays)
            span = max(ax1 - ax0, ay1 - ay0, 120.0)
            if span < g_span * 0.45:
                pad = max(span * 0.45, 60.0)
                return (ax0 - pad, ay0 - pad, ax1 + pad, ay1 + pad)

    # Priority 2: cluster around the median-position fine interior hole (e.g. micropillar / wedge / slit)
    if hole_boxes:
        fine = sorted(hole_boxes, key=lambda b: b[4])
        # Pick a representative fine hole near the middle of the array
        candidates = fine[: max(1, len(fine) // 2)]
        cx_all = (g_minx + g_maxx) / 2.0
        cy_all = (g_miny + g_maxy) / 2.0
        target = min(
            candidates,
            key=lambda b: ((b[0] + b[2]) / 2.0 - cx_all) ** 2 + ((b[1] + b[3]) / 2.0 - cy_all) ** 2,
        )
        tcx = (target[0] + target[2]) / 2.0
        tcy = (target[1] + target[3]) / 2.0
        win_half = max(target[4] * 4.5, 160.0)
        win_half = min(win_half, g_span * 0.22)
        if win_half * 2.0 < g_span * 0.45:
            return (tcx - win_half, tcy - win_half, tcx + win_half, tcy + win_half)

    # Priority 3: large high-density chip (> 2500 um) -> zoom into central 22% window
    if g_span >= 2500.0 and len(all_pts) >= 200:
        cx_all = (g_minx + g_maxx) / 2.0
        cy_all = (g_miny + g_maxy) / 2.0
        half = g_span * 0.14
        return (cx_all - half, cy_all - half, cx_all + half, cy_all + half)

    return None


def render_zoom_preview_png_bytes(
    preview_data: dict[str, Any],
    *,
    width: int = 1200,
    height: int = 780,
    channel_height_um: float | None = None,
) -> bytes | None:
    bounds = _pick_zoom_bounds(preview_data)
    if bounds is None:
        return None
    return _render_window(
        preview_data,
        width=width,
        height=height,
        channel_height_um=channel_height_um,
        window_bounds=bounds,
        title_prefix="ZOOM",
    )


def render_region_png_b64(
    preview_data: dict[str, Any],
    *,
    x_min: float,
    y_min: float,
    x_max: float,
    y_max: float,
    width: int = 1080,
    height: int = 720,
    channel_height_um: float | None = None,
    label: str = "ZOOM",
) -> str:
    """Render an arbitrary physical bounding box (in um) on demand for Active Vision inspection."""
    lo_x, hi_x = min(float(x_min), float(x_max)), max(float(x_min), float(x_max))
    lo_y, hi_y = min(float(y_min), float(y_max)), max(float(y_min), float(y_max))
    if hi_x - lo_x < 10.0:
        cx = (lo_x + hi_x) / 2.0
        lo_x, hi_x = cx - 5.0, cx + 5.0
    if hi_y - lo_y < 10.0:
        cy = (lo_y + hi_y) / 2.0
        lo_y, hi_y = cy - 5.0, cy + 5.0
    raw = _render_window(
        preview_data,
        width=width,
        height=height,
        channel_height_um=channel_height_um,
        window_bounds=(lo_x, lo_y, hi_x, hi_y),
        title_prefix=label[:10].upper(),
    )
    return base64.b64encode(raw).decode("ascii")


def measure_region_geometry(
    preview_data: dict[str, Any],
    *,
    x_min: float,
    y_min: float,
    x_max: float,
    y_max: float,
) -> dict[str, Any]:
    """Deterministic Shapely inspection of fluid geometry & holes inside an arbitrary box (in um)."""
    lo_x, hi_x = min(float(x_min), float(x_max)), max(float(x_min), float(x_max))
    lo_y, hi_y = min(float(y_min), float(y_max)), max(float(y_min), float(y_max))
    if hi_x - lo_x < 1.0:
        cx = (lo_x + hi_x) / 2.0
        lo_x, hi_x = cx - 5.0, cx + 5.0
    if hi_y - lo_y < 1.0:
        cy = (lo_y + hi_y) / 2.0
        lo_y, hi_y = cy - 5.0, cy + 5.0
    clip = shapely_box(lo_x, lo_y, hi_x, hi_y)

    fluid_polys: list[Polygon] = []
    hole_summaries: list[dict[str, Any]] = []
    for sh in preview_data.get("shapes") or []:
        if str(sh.get("kind") or "fluid").lower() != "fluid":
            continue
        ext = sh.get("exterior") or []
        holes = sh.get("holes") or []
        if len(ext) < 3:
            continue
        p = Polygon(ext, holes)
        if not p.is_valid:
            p = p.buffer(0)
        if not p.is_empty and p.intersects(clip):
            fluid_polys.append(p)
        for h in holes:
            if len(h) >= 3:
                hp = Polygon(h)
                if hp.intersects(clip):
                    hx0, hy0, hx1, hy1 = hp.bounds
                    hole_summaries.append({
                        "bbox_um": [round(hx0, 1), round(hy0, 1), round(hx1, 1), round(hy1, 1)],
                        "size_um": [round(hx1 - hx0, 1), round(hy1 - hy0, 1)],
                    })

    if not fluid_polys:
        return {"window_um": [round(lo_x, 1), round(lo_y, 1), round(hi_x, 1), round(hi_y, 1)], "fluid_present": False}

    clipped = unary_union(fluid_polys).intersection(clip)
    cb = clipped.bounds if not clipped.is_empty else (0.0, 0.0, 0.0, 0.0)
    return {
        "window_um": [round(lo_x, 1), round(lo_y, 1), round(hi_x, 1), round(hi_y, 1)],
        "fluid_present": not clipped.is_empty,
        "fluid_area_um2": round(float(clipped.area), 1),
        "fluid_bbox_um": [round(cb[0], 1), round(cb[1], 1), round(cb[2], 1), round(cb[3], 1)],
        "holes_in_window": len(hole_summaries),
        "hole_samples": hole_summaries[:8],
    }


def render_preview_png_b64(
    preview_data: dict[str, Any],
    *,
    width: int = 1200,
    height: int = 780,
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


def render_zoom_preview_png_b64(
    preview_data: dict[str, Any],
    *,
    width: int = 1200,
    height: int = 780,
    channel_height_um: float | None = None,
) -> str | None:
    raw = render_zoom_preview_png_bytes(
        preview_data,
        width=width,
        height=height,
        channel_height_um=channel_height_um,
    )
    if raw is None:
        return None
    return base64.b64encode(raw).decode("ascii")
