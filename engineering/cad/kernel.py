"""MicrofluidicsKernel: High-level parametric CAD DSL for FlowChip Studio v2.0.

Provides a fluent, microfluidic-first geometry API (`ChipBuilder`) with:
- Parametric primitives & curves (rect, well, channel, taper, bezier, arc)
- Boolean operations & arrays (union, subtract, array_2d, polar_array, mirror)
- Deterministic routing & edge alignment (connect, connect_many_to_edge)
- Mandatory port contract (mark_inlet / mark_outlet) for 100% COMSOL compatibility
"""
from __future__ import annotations

import math
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

from shapely.affinity import rotate as shp_rotate, scale as shp_scale, translate as shp_translate
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import unary_union


@dataclass(frozen=True)
class Anchor:
    """Semantic connection point with outward direction vector and optional channel width."""

    x: float
    y: float
    nx: float = 1.0
    ny: float = 0.0
    width: float | None = None

    def offset(self, dx: float = 0.0, dy: float = 0.0) -> "Anchor":
        return Anchor(self.x + dx, self.y + dy, self.nx, self.ny, self.width)

    def as_tuple(self) -> tuple[float, float]:
        return (self.x, self.y)


@dataclass
class ShapeRef:
    """Fluent handle around a Shapely geometry with semantic edge anchors."""

    geom: Any
    inlets: list[Anchor] = field(default_factory=list)
    outlets: list[Anchor] = field(default_factory=list)
    diameter: float | None = None
    is_well: bool = False
    features: list[dict[str, Any]] = field(default_factory=list)

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        return self.geom.bounds  # (minx, miny, maxx, maxy)

    @property
    def width(self) -> float:
        b = self.bounds
        return b[2] - b[0]

    @property
    def height(self) -> float:
        b = self.bounds
        return b[3] - b[1]

    @property
    def center(self) -> Anchor:
        b = self.bounds
        return Anchor((b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0, 0.0, 0.0)

    @property
    def left(self) -> Anchor:
        b = self.bounds
        return Anchor(b[0], (b[1] + b[3]) / 2.0, -1.0, 0.0)

    @property
    def right(self) -> Anchor:
        b = self.bounds
        return Anchor(b[2], (b[1] + b[3]) / 2.0, 1.0, 0.0)

    @property
    def top(self) -> Anchor:
        b = self.bounds
        return Anchor((b[0] + b[2]) / 2.0, b[3], 0.0, 1.0)

    @property
    def bottom(self) -> Anchor:
        b = self.bounds
        return Anchor((b[0] + b[2]) / 2.0, b[1], 0.0, -1.0)

    @property
    def left_edge(self) -> Anchor:
        return self.left

    @property
    def right_edge(self) -> Anchor:
        return self.right

    @property
    def top_edge(self) -> Anchor:
        return self.top

    @property
    def bottom_edge(self) -> Anchor:
        return self.bottom

    def inner_box(self, margin: float = 100.0) -> tuple[float, float, float, float]:
        minx, miny, maxx, maxy = self.bounds
        if maxx - minx <= 2 * margin or maxy - miny <= 2 * margin:
            raise ValueError(f"Margin {margin} um is too large for shape bounds {self.bounds}")
        return (minx + margin, miny + margin, maxx - margin, maxy - margin)

    def translate(self, dx: float, dy: float) -> "ShapeRef":
        def _tf(feats: list[dict[str, Any]]) -> list[dict[str, Any]]:
            out: list[dict[str, Any]] = []
            for f in feats:
                nf = dict(f)
                if "cx" in nf:
                    nf["cx"] = float(nf["cx"]) + dx
                if "cy" in nf:
                    nf["cy"] = float(nf["cy"]) + dy
                if "x0" in nf:
                    nf["x0"] = float(nf["x0"]) + dx
                if "x_end" in nf:
                    nf["x_end"] = float(nf["x_end"]) + dx
                if "y0" in nf:
                    nf["y0"] = float(nf["y0"]) + dy
                if "leaf_ys" in nf and isinstance(nf["leaf_ys"], list):
                    nf["leaf_ys"] = [float(y) + dy for y in nf["leaf_ys"]]
                if "stages" in nf and isinstance(nf["stages"], list):
                    nf["stages"] = [
                        {**s, "x": float(s["x"]) + dx, "y": float(s["y"]) + dy}
                        for s in nf["stages"]
                    ]
                if "p1" in nf:
                    nf["p1"] = (float(nf["p1"][0]) + dx, float(nf["p1"][1]) + dy)
                if "p2" in nf:
                    nf["p2"] = (float(nf["p2"][0]) + dx, float(nf["p2"][1]) + dy)
                if "pts" in nf and isinstance(nf["pts"], list):
                    nf["pts"] = [(float(x) + dx, float(y) + dy) for x, y in nf["pts"]]
                if "bounds" in nf and len(nf["bounds"]) == 4:
                    b = nf["bounds"]
                    nf["bounds"] = (b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy)
                out.append(nf)
            return out

        return ShapeRef(
            geom=shp_translate(self.geom, xoff=dx, yoff=dy),
            inlets=[a.offset(dx, dy) for a in self.inlets],
            outlets=[a.offset(dx, dy) for a in self.outlets],
            diameter=self.diameter,
            is_well=self.is_well,
            features=_tf(self.features) if self.features else [],
        )


def _as_xy(target: Anchor | ShapeRef | tuple[float, float] | list[float]) -> tuple[float, float]:
    if isinstance(target, Anchor):
        return (target.x, target.y)
    if isinstance(target, ShapeRef):
        return target.center.as_tuple()
    return (float(target[0]), float(target[1]))


def _as_geom(obj: Any) -> Any:
    return obj.geom if isinstance(obj, ShapeRef) else obj


def _rounded_rect(cx: float, cy: float, width: float, height: float, corner_radius: float = 0.0) -> Polygon:
    hw, hh = width / 2.0, height / 2.0
    box = Polygon([
        (cx - hw, cy - hh),
        (cx + hw, cy - hh),
        (cx + hw, cy + hh),
        (cx - hw, cy + hh),
    ])
    if corner_radius > 0:
        r = min(float(corner_radius), hw * 0.99, hh * 0.99)
        shrunk = box.buffer(-r, join_style=2)
        if not shrunk.is_empty:
            return shrunk.buffer(r, quad_segs=12)
    return box


def _adaptive_fillet_ring(
    coords: Sequence[tuple[float, float]],
    *,
    max_radius: float = 40.0,
    ratio: float = 0.22,
    min_radius: float = 1.5,
    min_turn_deg: float = 18.0,
    arc_segs: int = 8,
) -> list[tuple[float, float]]:
    """Fillet each sharp polygon vertex with a safe radius proportional to its two adjacent edge lengths."""
    pts = [(float(p[0]), float(p[1])) for p in coords]
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) <= 1e-6:
        pts.pop()
    n = len(pts)
    if n < 3:
        return pts

    min_turn_rad = math.radians(min_turn_deg)
    # Precompute signed turn angles and edge lengths so we never re-fillet vertices
    # that already lie on a smooth sampled circular/bezier arc.
    edge_lens: list[float] = [
        math.hypot(pts[(i + 1) % n][0] - pts[i][0], pts[(i + 1) % n][1] - pts[i][1])
        for i in range(n)
    ]
    signed_turns: list[float] = []
    for i in range(n):
        p_prev = pts[(i - 1) % n]
        p_cur = pts[i]
        p_next = pts[(i + 1) % n]
        d1x, d1y = p_cur[0] - p_prev[0], p_cur[1] - p_prev[1]
        d2x, d2y = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
        l1 = math.hypot(d1x, d1y)
        l2 = math.hypot(d2x, d2y)
        if l1 < 1e-6 or l2 < 1e-6:
            signed_turns.append(0.0)
        else:
            cross = (d1x * d2y - d1y * d2x) / (l1 * l2)
            dot_f = max(-1.0, min(1.0, (d1x * d2x + d1y * d2y) / (l1 * l2)))
            signed_turns.append(math.atan2(cross, dot_f))

    smooth_arc_rad = math.radians(36.0)
    out: list[tuple[float, float]] = []
    for i in range(n):
        p_prev = pts[(i - 1) % n]
        p_cur = pts[i]
        p_next = pts[(i + 1) % n]
        v1x, v1y = p_prev[0] - p_cur[0], p_prev[1] - p_cur[1]
        v2x, v2y = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
        len1 = math.hypot(v1x, v1y)
        len2 = math.hypot(v2x, v2y)
        if len1 < 1e-6 or len2 < 1e-6:
            continue
        u1x, u1y = v1x / len1, v1y / len1
        u2x, u2y = v2x / len2, v2y / len2
        dot = max(-1.0, min(1.0, u1x * u2x + u1y * u2y))
        interior = math.acos(dot)
        turn = math.pi - interior
        if turn < min_turn_rad or interior < 0.08:
            out.append(p_cur)
            continue

        # Skip vertices that are already part of a sampled smooth arc (e.g. circles, round bends)
        st_cur = signed_turns[i]
        if abs(st_cur) < smooth_arc_rad:
            st_prev = signed_turns[(i - 1) % n]
            st_next = signed_turns[(i + 1) % n]
            l_prev_prev = edge_lens[(i - 2) % n]
            l_next_next = edge_lens[(i + 1) % n]
            same_prev = (
                st_cur * st_prev > 0
                and abs(st_prev) < smooth_arc_rad
                and abs(st_cur - st_prev) < math.radians(12.0)
                and min(len1, l_prev_prev) > 1e-6
                and max(len1, l_prev_prev) <= min(len1, l_prev_prev) * 1.6
            )
            same_next = (
                st_cur * st_next > 0
                and abs(st_next) < smooth_arc_rad
                and abs(st_cur - st_next) < math.radians(12.0)
                and min(len2, l_next_next) > 1e-6
                and max(len2, l_next_next) <= min(len2, l_next_next) * 1.6
            )
            if same_prev or same_next:
                out.append(p_cur)
                continue

        # Tangent distance along each edge is capped by the SHORTER of the two incident edges
        half_ang = interior / 2.0
        tan_half = math.tan(half_ang)
        if tan_half < 1e-6:
            out.append(p_cur)
            continue
        t_max = min(len1, len2) * ratio
        r_safe = min(max_radius, t_max * tan_half)
        if r_safe < min_radius:
            out.append(p_cur)
            continue
        t_dist = r_safe / tan_half
        q1 = (p_cur[0] + u1x * t_dist, p_cur[1] + u1y * t_dist)
        q2 = (p_cur[0] + u2x * t_dist, p_cur[1] + u2y * t_dist)

        # Bisector direction from vertex toward fillet circle center
        bx, by = u1x + u2x, u1y + u2y
        blen = math.hypot(bx, by)
        if blen < 1e-9:
            out.append(p_cur)
            continue
        bx, by = bx / blen, by / blen
        c_dist = r_safe / math.sin(half_ang)
        cx, cy = p_cur[0] + bx * c_dist, p_cur[1] + by * c_dist

        a1 = math.atan2(q1[1] - cy, q1[0] - cx)
        a2 = math.atan2(q2[1] - cy, q2[0] - cx)
        da = a2 - a1
        while da > math.pi:
            da -= 2.0 * math.pi
        while da <= -math.pi:
            da += 2.0 * math.pi
        for s in range(arc_segs + 1):
            ang = a1 + da * (s / arc_segs)
            out.append((cx + r_safe * math.cos(ang), cy + r_safe * math.sin(ang)))
    return out


def _clean_ring(coords: Sequence[tuple[float, float]], *, ccw: bool) -> list[tuple[float, float]]:
    pts = [(round(float(x), 4), round(float(y), 4)) for x, y in coords]
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts = pts[:-1]
    dedup: list[tuple[float, float]] = []
    for p in pts:
        if not dedup or abs(p[0] - dedup[-1][0]) > 1e-6 or abs(p[1] - dedup[-1][1]) > 1e-6:
            dedup.append(p)
    if len(dedup) > 1 and abs(dedup[0][0] - dedup[-1][0]) <= 1e-6 and abs(dedup[0][1] - dedup[-1][1]) <= 1e-6:
        dedup.pop()
    if len(dedup) < 3:
        return dedup
    area2 = sum(
        dedup[i][0] * dedup[(i + 1) % len(dedup)][1] - dedup[(i + 1) % len(dedup)][0] * dedup[i][1]
        for i in range(len(dedup))
    )
    if (area2 < 0) == ccw:
        dedup.reverse()
    return dedup


_LAYER_PALETTE = (
    "#3b82f6",  # blue (Layer 1)
    "#ec4899",  # rose/pink (Layer 2)
    "#10b981",  # emerald (Layer 3)
    "#8b5cf6",  # violet (Layer 4)
    "#f59e0b",  # amber (Layer 5)
)


class ChipBuilder:
    """High-level parametric microfluidic chip builder (units: micrometers).

    Supports both classic single-layer chips and multi-layer stackable chips
    (e.g. stacked Organ-on-a-Chip with vascular/tissue layers, porous membranes,
    vertical interconnecting vias, and lithography alignment marks).
    """

    def __init__(
        self,
        channel_height_um: float = 100.0,
        fillet_radius_um: float | None = None,
        param_overrides: dict[str, float] | None = None,
    ):
        self.channel_height_um: float = float(channel_height_um)
        self.fillet_radius_um: float | None = float(fillet_radius_um) if fillet_radius_um else None
        self._param_overrides: dict[str, float] = {}
        if param_overrides:
            for k, v in param_overrides.items():
                try:
                    fv = float(v)
                    if math.isfinite(fv):
                        self._param_overrides[str(k).strip()] = fv
                except (TypeError, ValueError):
                    pass
        self._param_defs: list[dict[str, Any]] = []
        self._param_seen: set[str] = set()
        self._layers: dict[str, dict[str, Any]] = {
            "main": {
                "name": "main",
                "z_bottom": 0.0,
                "height": float(channel_height_um),
                "kind": "fluid",
                "color": _LAYER_PALETTE[0],
                "solids": [],
                "cuts": [],
            }
        }
        self._layer_order: list[str] = ["main"]
        self._active_layer: str = "main"
        self._vias: list[dict[str, Any]] = []
        self._alignment_spec: dict[str, float] | None = None
        self._ports: list[dict[str, Any]] = []
        self._port_names: set[str] = set()
        self._well_circles: list[tuple[str, float, float, float]] = []
        self._annotations: list[dict[str, Any]] = []
        self._features: list[dict[str, Any]] = []
        self._adaptive_fillet_cfg: dict[str, float] | None = (
            {"max_radius": 25.0, "ratio": 0.18, "min_radius": 1.5}
            if fillet_radius_um is None
            else None
        )

    @property
    def _solids(self) -> list[Any]:
        return self._layers[self._active_layer]["solids"]

    @property
    def _cuts(self) -> list[Any]:
        return self._layers[self._active_layer]["cuts"]

    def set_height(self, height_um: float) -> "ChipBuilder":
        if height_um <= 0 or height_um > 200_000:
            raise ValueError(f"channel_height must be in (0, 200000] um, got {height_um}")
        self.channel_height_um = float(height_um)
        self._layers[self._active_layer]["height"] = float(height_um)
        return self

    def param(
        self,
        key: str,
        default: float,
        *,
        label: str | None = None,
        unit: str = "μm",
        min: float | None = None,
        max: float | None = None,
        min_val: float | None = None,
        max_val: float | None = None,
    ) -> float:
        """Declare a user-editable parametric dimension (returned as float, overridable without LLM)."""
        clean_key = str(key).strip()
        if not clean_key:
            raise ValueError("chip.param key must be non-empty")
        default_f = float(default)
        if not math.isfinite(default_f):
            raise ValueError(f"chip.param '{clean_key}' default must be finite")
        lo = min if min is not None else min_val
        hi = max if max is not None else max_val
        lo_f = float(lo) if lo is not None and math.isfinite(float(lo)) else None
        hi_f = float(hi) if hi is not None and math.isfinite(float(hi)) else None
        if lo_f is not None and hi_f is not None and lo_f > hi_f:
            lo_f, hi_f = hi_f, lo_f
        val = self._param_overrides.get(clean_key, default_f)
        if lo_f is not None and val < lo_f:
            val = lo_f
        if hi_f is not None and val > hi_f:
            val = hi_f
        if clean_key not in self._param_seen and len(self._param_defs) < 32:
            self._param_seen.add(clean_key)
            entry: dict[str, Any] = {
                "key": clean_key,
                "label": (str(label).strip() if label else clean_key)[:48],
                "value": round(val, 4),
                "default": round(default_f, 4),
                "unit": str(unit or "μm")[:16],
            }
            if lo_f is not None:
                entry["min"] = round(lo_f, 4)
            if hi_f is not None:
                entry["max"] = round(hi_f, 4)
            self._param_defs.append(entry)
        return val

    def dim(
        self,
        p1: Anchor | ShapeRef | tuple[float, float],
        p2: Anchor | ShapeRef | tuple[float, float],
        label: str | None = None,
        *,
        offset: float = 0.0,
    ) -> "ChipBuilder":
        """Attach an engineering dimension callout between two points (rendered in 2D canvas & DXF)."""
        if len(self._annotations) >= 64:
            return self
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        dist = math.hypot(x2 - x1, y2 - y1)
        if not math.isfinite(dist) or dist < 1e-6:
            return self
        dist_txt = f"{int(round(dist))}" if abs(dist - round(dist)) < 0.05 else f"{round(dist, 1):g}"
        if label and str(label).strip():
            raw_lbl = str(label).strip()
            has_unit = any(u in raw_lbl.lower() for u in ("μm", "um", "mm", "deg", "°"))
            clean_label = raw_lbl[:64] if has_unit else f"{raw_lbl} {dist_txt} μm"[:64]
        else:
            clean_label = f"{dist_txt} μm"
        self._annotations.append({
            "kind": "dim",
            "p1": [round(x1, 4), round(y1, 4)],
            "p2": [round(x2, 4), round(y2, 4)],
            "length_um": round(dist, 2),
            "label": clean_label,
            "offset": round(float(offset), 2),
            "layer": "DIMENSIONS",
        })
        return self

    def dim_angle(
        self,
        vertex: Anchor | ShapeRef | tuple[float, float] | list[float],
        p1: Anchor | ShapeRef | tuple[float, float] | list[float],
        p2: Anchor | ShapeRef | tuple[float, float] | list[float],
        label: str | None = None,
        *,
        radius: float = 25.0,
    ) -> "ChipBuilder":
        """Attach an engineering angle callout at `vertex` between `vertex->p1` and `vertex->p2`."""
        vx, vy = _as_xy(vertex)
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        a1 = math.atan2(y1 - vy, x1 - vx)
        a2 = math.atan2(y2 - vy, x2 - vx)
        diff = abs(a2 - a1) % (2.0 * math.pi)
        if diff > math.pi:
            diff = 2.0 * math.pi - diff
        deg = math.degrees(diff)
        if not math.isfinite(deg) or deg < 0.1:
            return self
        deg_txt = f"{int(round(deg))}" if abs(deg - round(deg)) < 0.05 else f"{round(deg, 1):g}"
        if label and str(label).strip():
            raw_lbl = str(label).strip()
            has_unit = any(u in raw_lbl.lower() for u in ("°", "deg"))
            clean_label = raw_lbl[:48] if has_unit else f"{raw_lbl} {deg_txt}°"[:48]
        else:
            clean_label = f"{deg_txt}°"
        return self.annotate_angle(vertex, p1, p2, label=clean_label, radius=radius)

    def enable_adaptive_fillet(
        self,
        max_radius_um: float = 40.0,
        *,
        edge_ratio: float = 0.22,
        min_radius_um: float = 1.5,
    ) -> "ChipBuilder":
        """Enable per-corner adaptive safe filleting: long edges get larger fillets, short edges get tiny safe fillets."""
        if max_radius_um <= 0:
            self._adaptive_fillet_cfg = None
            return self
        self._adaptive_fillet_cfg = {
            "max_radius": float(max_radius_um),
            "ratio": max(0.05, min(0.38, float(edge_ratio))),
            "min_radius": max(0.2, float(min_radius_um)),
        }
        return self

    def adaptive_fillet(
        self,
        obj: ShapeRef,
        *,
        max_radius_um: float = 40.0,
        edge_ratio: float = 0.22,
        min_radius_um: float = 1.5,
        add: bool = True,
    ) -> ShapeRef:
        """Apply per-vertex adaptive safe filleting to a ShapeRef based on each corner's two adjacent edge lengths."""
        geom = _as_geom(obj)
        polys = self._extract_polys(geom)
        out_polys: list[Polygon] = []
        for p in polys:
            new_ext = _adaptive_fillet_ring(
                list(p.exterior.coords),
                max_radius=float(max_radius_um),
                ratio=max(0.05, min(0.38, float(edge_ratio))),
                min_radius=max(0.2, float(min_radius_um)),
            )
            np_poly = Polygon(new_ext, [list(r.coords) for r in p.interiors])
            if not np_poly.is_valid:
                np_poly = np_poly.buffer(0)
            if not np_poly.is_empty:
                out_polys.append(np_poly)
        res_geom = unary_union(out_polys) if out_polys else geom
        ref = ShapeRef(geom=res_geom)
        if add:
            self._solids.append(res_geom)
        return ref

    def set_fillet(self, radius_um: float | None) -> "ChipBuilder":
        if radius_um is None or radius_um <= 0:
            self.fillet_radius_um = None
            self._adaptive_fillet_cfg = None
        else:
            if radius_um > 5000:
                raise ValueError(f"fillet_radius_um must be <= 5000 um, got {radius_um}")
            self.fillet_radius_um = float(radius_um)
            self._adaptive_fillet_cfg = None
        return self

    # --- Multi-layer stackable chip API ---

    @contextmanager
    def layer(
        self,
        name: str,
        z_bottom: float | None = None,
        height: float | None = None,
        *,
        kind: str = "fluid",
        color: str | None = None,
    ):
        """Enter a named Z-stack layer (e.g. `with chip.layer('top', z_bottom=120, height=100):`)."""
        clean = str(name).strip()
        if not clean:
            raise ValueError("Layer name cannot be empty")
        clean_kind = str(kind or "fluid").strip().lower()
        if clean_kind not in {"fluid", "membrane"}:
            clean_kind = "fluid"
        if clean not in self._layers:
            if z_bottom is None:
                prev_tops = [
                    float(l["z_bottom"]) + float(l["height"])
                    for l in self._layers.values()
                    if l["solids"] or l["name"] != "main"
                ]
                zb = max(prev_tops) if prev_tops else 0.0
            else:
                zb = float(z_bottom)
            h = float(height) if height is not None else (20.0 if clean_kind == "membrane" else self.channel_height_um)
            if h <= 0 or h > 200_000:
                raise ValueError(f"Layer '{clean}' height must be in (0, 200000] um, got {h}")
            fluid_idx = sum(1 for l in self._layers.values() if l["kind"] == "fluid" and l["name"] != "main")
            default_color = "#06b6d4" if clean_kind == "membrane" else _LAYER_PALETTE[fluid_idx % len(_LAYER_PALETTE)]
            self._layers[clean] = {
                "name": clean,
                "z_bottom": zb,
                "height": h,
                "kind": clean_kind,
                "color": color or default_color,
                "solids": [],
                "cuts": [],
            }
            self._layer_order.append(clean)
        else:
            if z_bottom is not None:
                self._layers[clean]["z_bottom"] = float(z_bottom)
            if height is not None:
                self._layers[clean]["height"] = float(height)
            if color:
                self._layers[clean]["color"] = color
        prev = self._active_layer
        self._active_layer = clean
        try:
            yield self
        finally:
            self._active_layer = prev

    def via(
        self,
        diameter: float,
        center: Anchor | ShapeRef | tuple[float, float],
        from_layer: str,
        to_layer: str,
    ) -> ShapeRef:
        """Create a vertical interconnecting via hole bridging two stacked layers."""
        cx, cy = _as_xy(center)
        d = float(diameter)
        if d <= 0:
            raise ValueError(f"Via diameter must be > 0, got {d}")
        f_name = str(from_layer).strip()
        t_name = str(to_layer).strip()
        if f_name not in self._layers:
            raise ValueError(f"Via from_layer '{f_name}' not defined yet")
        if t_name not in self._layers:
            raise ValueError(f"Via to_layer '{t_name}' not defined yet")
        poly = Point(cx, cy).buffer(d / 2.0, resolution=16)
        self._vias.append({
            "geom": poly,
            "center": (cx, cy),
            "diameter": d,
            "from_layer": f_name,
            "to_layer": t_name,
        })
        return ShapeRef(geom=poly, diameter=d)

    def alignment_marks(self, margin: float = 350.0, size: float = 200.0, line_width: float = 25.0) -> "ChipBuilder":
        """Auto-place 4 corner lithography/bonding alignment crosses around the chip footprint."""
        self._alignment_spec = {
            "margin": max(50.0, float(margin)),
            "size": max(40.0, float(size)),
            "line_width": max(5.0, float(line_width)),
        }
        return self

    # --- Primitives ---

    def add(self, obj: Any) -> ShapeRef:
        """Add an existing ShapeRef or Shapely geometry to the fluid domain."""
        ref = obj if isinstance(obj, ShapeRef) else ShapeRef(geom=obj)
        self._solids.append(ref.geom)
        if ref.features:
            self._features.extend(ref.features)
        if ref.is_well and ref.diameter and ref.diameter > 0:
            c = ref.geom.centroid
            self._well_circles.append((self._active_layer, float(c.x), float(c.y), float(ref.diameter) / 2.0))
        return ref

    def union(self, obj: Any) -> ShapeRef:
        return self.add(obj)

    def subtract(self, obj: Any) -> None:
        """Subtract obstacles (e.g. micropillars, posts, barriers) from the fluid domain."""
        g = _as_geom(obj)
        self._cuts.append(g)
        if isinstance(obj, ShapeRef) and obj.features:
            self._features.extend(obj.features)
        elif isinstance(obj, ShapeRef) and obj.diameter and obj.diameter > 0:
            c = g.centroid
            self._features.append({"kind": "pillar", "cx": float(c.x), "cy": float(c.y), "d": float(obj.diameter)})
        elif isinstance(g, Polygon) and not g.is_empty:
            coords = list(g.exterior.coords)[:-1]
            if 3 <= len(coords) <= 12:
                self._features.append({"kind": "obstacle_poly", "pts": [(float(x), float(y)) for x, y in coords], "bounds": g.bounds})

    def rect(
        self,
        width: float,
        height: float,
        center: Anchor | tuple[float, float] = (0.0, 0.0),
        corner_radius: float = 0.0,
        angle_deg: float = 0.0,
        *,
        add: bool = True,
    ) -> ShapeRef:
        cx, cy = _as_xy(center)
        poly = _rounded_rect(cx, cy, float(width), float(height), float(corner_radius))
        if abs(angle_deg) > 1e-9:
            poly = shp_rotate(poly, angle_deg, origin=(cx, cy))
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
            if abs(angle_deg) < 1e-3 and float(width) >= 2.0 and float(height) >= 2.0:
                self._features.append({"kind": "rect", "cx": cx, "cy": cy, "w": float(width), "h": float(height)})
        return ref

    def circle(
        self,
        diameter: float,
        center: Anchor | tuple[float, float] = (0.0, 0.0),
        *,
        add: bool = True,
    ) -> ShapeRef:
        cx, cy = _as_xy(center)
        # Adaptive polygon resolution: keeps micropillar arrays lightweight for COMSOL meshing
        res = 10 if (not add or float(diameter) <= 150.0) else 20
        poly = Point(cx, cy).buffer(float(diameter) / 2.0, resolution=res)
        ref = ShapeRef(geom=poly, diameter=float(diameter))
        if add:
            self._solids.append(poly)
        return ref

    def ellipse(
        self,
        rx: float,
        ry: float,
        center: Anchor | ShapeRef | tuple[float, float] = (0.0, 0.0),
        *,
        angle_deg: float = 0.0,
        add: bool = True,
    ) -> ShapeRef:
        if float(rx) <= 0 or float(ry) <= 0:
            raise ValueError(f"Ellipse radii must be > 0, got rx={rx}, ry={ry}")
        cx, cy = _as_xy(center)
        poly = Point(0.0, 0.0).buffer(1.0, resolution=20)
        poly = shp_scale(poly, xfact=float(rx), yfact=float(ry), origin=(0.0, 0.0))
        if abs(float(angle_deg)) > 1e-6:
            poly = shp_rotate(poly, float(angle_deg), origin=(0.0, 0.0))
        poly = shp_translate(poly, xoff=cx, yoff=cy)
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def slot(
        self,
        p1: Anchor | ShapeRef | tuple[float, float],
        p2: Anchor | ShapeRef | tuple[float, float],
        width: float,
        *,
        add: bool = True,
    ) -> ShapeRef:
        """CAD Straight Slot (stadium/racetrack shape with semicircular ends)."""
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        if float(width) <= 0:
            raise ValueError(f"Slot width must be > 0, got {width}")
        poly = LineString([(x1, y1), (x2, y2)]).buffer(float(width) / 2.0, cap_style=1, quad_segs=16)
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def regular_polygon(
        self,
        sides: int,
        radius: float,
        center: Anchor | ShapeRef | tuple[float, float] = (0.0, 0.0),
        *,
        angle_deg: float = 0.0,
        inscribed: bool = True,
        add: bool = True,
    ) -> ShapeRef:
        """CAD Regular Polygon (triangle, hexagon, octagon, etc.)."""
        n = int(sides)
        r = float(radius)
        if n < 3 or n > 128 or r <= 0:
            raise ValueError(f"regular_polygon requires sides in [3,128] and radius > 0, got sides={n}, radius={r}")
        if not inscribed:
            r = r / math.cos(math.pi / n)
        cx, cy = _as_xy(center)
        base_rad = math.radians(float(angle_deg))
        pts = [
            (cx + r * math.cos(base_rad + 2.0 * math.pi * k / n), cy + r * math.sin(base_rad + 2.0 * math.pi * k / n))
            for k in range(n)
        ]
        poly = Polygon(pts)
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def annulus(
        self,
        outer_diameter: float,
        inner_diameter: float,
        center: Anchor | ShapeRef | tuple[float, float] = (0.0, 0.0),
        *,
        start_deg: float = 0.0,
        end_deg: float = 360.0,
        add: bool = True,
    ) -> ShapeRef:
        """CAD Ring / Annular Sector (full ring when end_deg - start_deg >= 360)."""
        ro = float(outer_diameter) / 2.0
        ri = float(inner_diameter) / 2.0
        if ro <= 0 or ri < 0 or ri >= ro:
            raise ValueError(f"annulus requires outer_diameter > inner_diameter >= 0, got {outer_diameter}, {inner_diameter}")
        cx, cy = _as_xy(center)
        sweep = float(end_deg) - float(start_deg)
        if abs(sweep) >= 359.9:
            outer = Point(cx, cy).buffer(ro, resolution=24)
            poly = outer.difference(Point(cx, cy).buffer(ri, resolution=24)) if ri > 1e-6 else outer
        else:
            steps = max(12, int(abs(sweep) / 5.0))
            angs = [math.radians(float(start_deg) + sweep * k / steps) for k in range(steps + 1)]
            outer_pts = [(cx + ro * math.cos(a), cy + ro * math.sin(a)) for a in angs]
            inner_pts = [(cx + ri * math.cos(a), cy + ri * math.sin(a)) for a in reversed(angs)] if ri > 1e-6 else [(cx, cy)]
            poly = Polygon(outer_pts + inner_pts)
            if not poly.is_valid:
                poly = poly.buffer(0)
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def sector(
        self,
        radius: float,
        start_deg: float,
        end_deg: float,
        center: Anchor | ShapeRef | tuple[float, float] = (0.0, 0.0),
        *,
        add: bool = True,
    ) -> ShapeRef:
        """CAD Circular Sector / Pie Wedge."""
        return self.annulus(float(radius) * 2.0, 0.0, center, start_deg=start_deg, end_deg=end_deg, add=add)

    def chamfer_rect(
        self,
        width: float,
        height: float,
        center: Anchor | ShapeRef | tuple[float, float] = (0.0, 0.0),
        *,
        chamfer: float = 0.0,
        angle_deg: float = 0.0,
        add: bool = True,
    ) -> ShapeRef:
        """CAD Chamfered Rectangle with optional 45-deg corner chamfers and rotation."""
        w, h = float(width), float(height)
        if w <= 0 or h <= 0:
            raise ValueError(f"chamfer_rect requires positive width and height, got {w}, {h}")
        c = max(0.0, min(float(chamfer), min(w, h) * 0.45))
        hw, hh = w / 2.0, h / 2.0
        if c > 1e-6:
            pts = [
                (-hw + c, -hh), (hw - c, -hh), (hw, -hh + c), (hw, hh - c),
                (hw - c, hh), (-hw + c, hh), (-hw, hh - c), (-hw, -hh + c),
            ]
        else:
            pts = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
        poly = Polygon(pts)
        if abs(float(angle_deg)) > 1e-6:
            poly = shp_rotate(poly, float(angle_deg), origin=(0.0, 0.0))
        cx, cy = _as_xy(center)
        poly = shp_translate(poly, xoff=cx, yoff=cy)
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def rounded_polygon(
        self,
        points: Sequence[tuple[float, float]],
        corner_radius: float = 0.0,
        *,
        add: bool = True,
    ) -> ShapeRef:
        """CAD Polygon with optional smooth corner rounding (inward+outward morphological fillet)."""
        poly = Polygon([(float(p[0]), float(p[1])) for p in points])
        if not poly.is_valid:
            poly = poly.buffer(0)
        r = max(0.0, float(corner_radius))
        if r > 1e-6:
            filleted = poly.buffer(-r, quad_segs=10).buffer(r, quad_segs=10)
            if not filleted.is_empty and filleted.is_valid:
                poly = filleted
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def spline_channel(
        self,
        points: Sequence[Anchor | tuple[float, float]],
        width: float,
        *,
        samples_per_seg: int = 16,
        cap: str = "round",
        add: bool = True,
    ) -> ShapeRef:
        """CAD Interpolating Spline Channel (Catmull-Rom curve passing through all control points)."""
        pts = [_as_xy(p) for p in points]
        if len(pts) < 2:
            raise ValueError("spline_channel requires at least 2 points")
        if len(pts) == 2:
            return self.channel(pts[0], pts[1], width, cap=cap, add=add)
        ext = [pts[0], *pts, pts[-1]]
        sampled: list[tuple[float, float]] = []
        n_sub = max(4, min(48, int(samples_per_seg)))
        for idx in range(1, len(ext) - 2):
            p0, p1, p2, p3 = ext[idx - 1], ext[idx], ext[idx + 1], ext[idx + 2]
            for s in range(n_sub):
                t = s / n_sub
                t2, t3 = t * t, t * t * t
                x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
                y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
                sampled.append((x, y))
        sampled.append(pts[-1])
        cap_map = {"round": 1, "flat": 2, "square": 3}
        cap_style = cap_map.get(str(cap).strip().lower(), 1)
        poly = LineString(sampled).buffer(float(width) / 2.0, cap_style=cap_style, join_style=1, quad_segs=12)
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def offset_shape(
        self,
        obj: ShapeRef,
        distance: float,
        *,
        join: str = "round",
        add: bool = False,
    ) -> ShapeRef:
        """CAD Offset (expand when distance > 0, shrink when distance < 0)."""
        join_map = {"round": 1, "mitre": 2, "miter": 2, "bevel": 3}
        js = join_map.get(str(join).strip().lower(), 1)
        geom = _as_geom(obj).buffer(float(distance), join_style=js, quad_segs=12)
        if geom.is_empty:
            raise ValueError(f"offset_shape(distance={distance}) collapsed geometry to empty")
        ref = ShapeRef(geom=geom)
        if add:
            self._solids.append(geom)
        return ref

    def rotate_shape(
        self,
        obj: ShapeRef,
        angle_deg: float,
        origin: Anchor | tuple[float, float] = (0.0, 0.0),
        *,
        add: bool = True,
    ) -> ShapeRef:
        """CAD Rotate any ShapeRef around `origin` by `angle_deg` degrees (preserves rotated anchors)."""
        ox, oy = _as_xy(origin)
        ang = float(angle_deg)
        rad = math.radians(ang)
        ca, sa = math.cos(rad), math.sin(rad)

        def _rot_anchor(a: Anchor) -> Anchor:
            dx, dy = a.x - ox, a.y - oy
            return Anchor(
                ox + dx * ca - dy * sa,
                oy + dx * sa + dy * ca,
                a.nx * ca - a.ny * sa,
                a.nx * sa + a.ny * ca,
                a.width,
            )

        geom = shp_rotate(_as_geom(obj), ang, origin=(ox, oy))
        inlets = [_rot_anchor(a) for a in obj.inlets] if isinstance(obj, ShapeRef) else []
        outlets = [_rot_anchor(a) for a in obj.outlets] if isinstance(obj, ShapeRef) else []
        diam = obj.diameter if isinstance(obj, ShapeRef) else None
        is_w = obj.is_well if isinstance(obj, ShapeRef) else False
        ref = ShapeRef(geom=geom, inlets=inlets, outlets=outlets, diameter=diam, is_well=is_w)
        if add:
            self._solids.append(geom)
            if is_w and diam and diam > 0:
                c = geom.centroid
                self._well_circles.append((self._active_layer, float(c.x), float(c.y), float(diam) / 2.0))
        return ref

    def well(
        self,
        diameter: float,
        center: Anchor | tuple[float, float] = (0.0, 0.0),
        *,
        add: bool = True,
    ) -> ShapeRef:
        cx, cy = _as_xy(center)
        if add and float(diameter) > 0:
            self._well_circles.append((self._active_layer, cx, cy, float(diameter) / 2.0))
        ref = self.circle(diameter=diameter, center=(cx, cy), add=add)
        ref.is_well = True
        return ref

    def pillar(
        self,
        diameter: float,
        center: Anchor | tuple[float, float] = (0.0, 0.0),
    ) -> ShapeRef:
        """Create a circular solid micropillar obstacle and immediately subtract it from the fluid domain."""
        ref = self.circle(diameter=diameter, center=center, add=False)
        self.subtract(ref)
        return ref

    def support_pillars(
        self,
        diameter: float = 20.0,
        pitch: float = 100.0,
        min_channel_width: float = 200.0,
        *,
        clearance: float | None = None,
        exclude_ports: bool = True,
    ) -> ShapeRef:
        """Deterministically place symmetric PDMS anti-collapse support pillars in ALL wide regions (>= min_channel_width).

        Uses morphological erosion (`domain.buffer(-(min_channel_width/2 - 1))`) so narrow channels,
        throats, and small chambers are mathematically excluded without manual coordinate arithmetic.
        Call AFTER adding the fluid channels/trees and wells on the active layer.
        """
        from shapely.prepared import prep as shp_prep

        d = float(diameter)
        p = float(pitch)
        min_w = float(min_channel_width)
        if d <= 0 or p <= d or min_w <= d:
            raise ValueError(
                f"support_pillars requires diameter > 0 ({d}), pitch > diameter ({p}), and min_channel_width > diameter ({min_w})"
            )
        if not self._solids:
            return ShapeRef(geom=Polygon())

        r = d / 2.0
        if clearance is not None:
            wall_clear = float(clearance)
            if wall_clear < 0:
                raise ValueError(f"support_pillars clearance must be >= 0, got {wall_clear}")
        else:
            wall_clear = min(max(d, min(40.0, min_w * 0.2)), max(1.0, min_w * 0.5 - r - 1.0))
        domain = unary_union(self._solids)
        if not domain.is_valid:
            domain = domain.buffer(0)
        if domain.is_empty:
            return ShapeRef(geom=Polygon())

        # Erode by (min_w / 2 - 1) so channels of exact width == min_w survive as a centerline ribbon
        # while narrower channels (< min_w) vanish completely.
        erode_r = max(r + 1.0, min_w * 0.5 - 1.0)
        wide_core = domain.buffer(-erode_r, join_style=2)
        if wide_core.is_empty:
            return ShapeRef(geom=Polygon())

        margin = r + wall_clear
        expand_r = max(0.0, erode_r - margin)
        safe_zone = wide_core.buffer(expand_r, join_style=2) if expand_r > 0 else wide_core
        inner_safe = domain.buffer(-margin, join_style=2)
        if inner_safe.is_empty:
            return ShapeRef(geom=Polygon())
        safe_zone = safe_zone.intersection(inner_safe)
        if self._cuts:
            safe_zone = safe_zone.difference(unary_union(self._cuts).buffer(margin, quad_segs=8))
        if exclude_ports:
            well_masks = [
                Point(wx, wy).buffer(wr + r + 15.0, quad_segs=12)
                for lname, wx, wy, wr in self._well_circles
                if lname == self._active_layer
            ]
            for pt in self._ports:
                if str(pt.get("layer") or "main") != self._active_layer:
                    continue
                pd = float(pt.get("diameter_um") or pt.get("port_diameter_um") or 0.0)
                if pd > 0:
                    c = pt.get("center_um") or [0.0, 0.0]
                    well_masks.append(Point(float(c[0]), float(c[1])).buffer(pd / 2.0 + r + 15.0, quad_segs=12))
            if well_masks:
                safe_zone = safe_zone.difference(unary_union(well_masks))
        if safe_zone.is_empty:
            return ShapeRef(geom=Polygon())

        minx, miny, maxx, maxy = safe_zone.bounds
        cx = (minx + maxx) / 2.0
        cy = (miny + maxy) / 2.0
        nx = int(math.ceil((maxx - minx) / (2.0 * p))) + 1
        ny = int(math.ceil((maxy - miny) / (2.0 * p))) + 1
        prepared = shp_prep(safe_zone)
        pillars: list[Polygon] = []
        for ix in range(-nx, nx + 1):
            px = cx + ix * p
            if px < minx - 1e-6 or px > maxx + 1e-6:
                continue
            for iy in range(-ny, ny + 1):
                py = cy + iy * p
                if py < miny - 1e-6 or py > maxy + 1e-6:
                    continue
                if prepared.contains(Point(px, py)):
                    pillars.append(Point(px, py).buffer(r, quad_segs=10))
                    if len(pillars) >= 8000:
                        break
            if len(pillars) >= 8000:
                break

        if not pillars:
            return ShapeRef(geom=Polygon())
        cut_geom = unary_union(pillars)
        self._cuts.append(cut_geom)
        c0 = pillars[0].centroid
        self._features.append({"kind": "support_pillars", "d": d, "pitch": p, "cx": float(c0.x), "cy": float(c0.y)})
        return ShapeRef(geom=cut_geom)

    def polygon(self, points: Sequence[tuple[float, float]], *, add: bool = True) -> ShapeRef:
        poly = Polygon([(float(x), float(y)) for x, y in points])
        if not poly.is_valid:
            poly = poly.buffer(0)
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    # --- Relative placement helpers ---

    def place_right_of(self, ref: ShapeRef | Anchor, obj: ShapeRef, gap: float = 500.0) -> ShapeRef:
        anchor = ref.right if isinstance(ref, ShapeRef) else ref
        b = obj.bounds
        dx = (anchor.x + float(gap)) - b[0]
        dy = anchor.y - (b[1] + b[3]) / 2.0
        moved = obj.translate(dx, dy)
        self._solids.append(moved.geom)
        if moved.features:
            self._features.extend(moved.features)
        return moved

    def place_left_of(self, ref: ShapeRef | Anchor, obj: ShapeRef, gap: float = 500.0) -> ShapeRef:
        anchor = ref.left if isinstance(ref, ShapeRef) else ref
        b = obj.bounds
        dx = (anchor.x - float(gap)) - b[2]
        dy = anchor.y - (b[1] + b[3]) / 2.0
        moved = obj.translate(dx, dy)
        self._solids.append(moved.geom)
        if moved.features:
            self._features.extend(moved.features)
        return moved

    # --- Channels & curves ---

    def channel(
        self,
        p1: Anchor | ShapeRef | tuple[float, float],
        p2: Anchor | ShapeRef | tuple[float, float],
        width: float,
        *,
        cap: str = "flat",
        add: bool = True,
    ) -> ShapeRef:
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        if math.hypot(x2 - x1, y2 - y1) < 1e-6:
            raise ValueError("Channel start and end points must be distinct")
        cap_map = {"round": 1, "flat": 2, "square": 3}
        cap_style = cap_map.get(str(cap).strip().lower(), 1)
        poly = LineString([(x1, y1), (x2, y2)]).buffer(
            float(width) / 2.0, cap_style=cap_style, join_style=2, quad_segs=10
        )
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
            seg_len = math.hypot(x2 - x1, y2 - y1)
            if seg_len >= 4.0 and float(width) >= 1.0:
                self._features.append({
                    "kind": "channel",
                    "p1": (x1, y1),
                    "p2": (x2, y2),
                    "w": float(width),
                    "len": seg_len,
                })
        return ref

    def taper(
        self,
        p1: Anchor | ShapeRef | tuple[float, float],
        p2: Anchor | ShapeRef | tuple[float, float],
        width_start: float,
        width_end: float,
        *,
        cap: str = "flat",
        add: bool = True,
    ) -> ShapeRef:
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        length = math.hypot(x2 - x1, y2 - y1)
        if length < 1e-6:
            raise ValueError("Taper start and end points must be distinct")
        nx, ny = -(y2 - y1) / length, (x2 - x1) / length
        ws, we = float(width_start) / 2.0, float(width_end) / 2.0
        poly = Polygon([
            (x1 + nx * ws, y1 + ny * ws),
            (x2 + nx * we, y2 + ny * we),
            (x2 - nx * we, y2 - ny * we),
            (x1 - nx * ws, y1 - ny * ws),
        ])
        cap_mode = str(cap).strip().lower()
        parts: list[Any] = [poly]
        # Add tangent semicircular end-caps so angled taper joints never form V-notches or steps,
        # while avoiding backward overhang on very short abrupt step tapers (where radius >= length).
        if cap_mode in {"round", "start"} and ws > 1e-6 and (cap_mode == "start" or ws < length * 0.9):
            parts.append(Point(x1, y1).buffer(ws, resolution=12))
        if cap_mode in {"round", "end"} and we > 1e-6 and (cap_mode == "end" or we < length * 0.9):
            parts.append(Point(x2, y2).buffer(we, resolution=12))
        geom = unary_union(parts) if len(parts) > 1 else poly
        ref = ShapeRef(geom=geom)
        if add:
            self._solids.append(geom)
            if length >= 4.0:
                self._features.append({
                    "kind": "taper",
                    "p1": (x1, y1),
                    "p2": (x2, y2),
                    "ws": float(width_start),
                    "we": float(width_end),
                    "len": length,
                })
        return ref

    def polyline_channel(
        self,
        points: Sequence[Anchor | tuple[float, float]],
        width: float,
        *,
        rounded: bool = True,
        cap: str = "flat",
        add: bool = True,
    ) -> ShapeRef:
        pts = [_as_xy(p) for p in points]
        if len(pts) < 2:
            raise ValueError("polyline_channel requires at least 2 points")
        line = LineString(pts)
        cap_map = {"round": 1, "flat": 2, "square": 3}
        cap_style = cap_map.get(str(cap).strip().lower(), 2)
        poly = line.buffer(
            float(width) / 2.0,
            cap_style=cap_style,
            join_style=1 if rounded else 2,
            quad_segs=12,
        )
        ref = ShapeRef(geom=poly)
        if add:
            self._solids.append(poly)
        return ref

    def bezier_channel(
        self,
        p0: Anchor | tuple[float, float],
        p1: Anchor | tuple[float, float],
        p2: Anchor | tuple[float, float],
        p3: Anchor | tuple[float, float],
        width: float,
        steps: int = 32,
        *,
        add: bool = True,
    ) -> ShapeRef:
        x0, y0 = _as_xy(p0)
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        x3, y3 = _as_xy(p3)
        pts = []
        for i in range(max(4, steps) + 1):
            t = i / max(4, steps)
            mt = 1.0 - t
            x = mt**3 * x0 + 3 * mt**2 * t * x1 + 3 * mt * t**2 * x2 + t**3 * x3
            y = mt**3 * y0 + 3 * mt**2 * t * y1 + 3 * mt * t**2 * y2 + t**3 * y3
            pts.append((x, y))
        return self.polyline_channel(pts, width=width, rounded=True, add=add)

    def arc_channel(
        self,
        center: Anchor | tuple[float, float],
        radius: float,
        start_deg: float,
        end_deg: float,
        width: float,
        steps: int = 32,
        *,
        add: bool = True,
    ) -> ShapeRef:
        cx, cy = _as_xy(center)
        pts = []
        n = max(4, steps)
        for i in range(n + 1):
            ang = math.radians(start_deg + (end_deg - start_deg) * (i / n))
            pts.append((cx + radius * math.cos(ang), cy + radius * math.sin(ang)))
        return self.polyline_channel(pts, width=width, rounded=True, add=add)

    # --- Deterministic routing ---

    def connect(
        self,
        a1: Anchor | ShapeRef | tuple[float, float],
        a2: Anchor | ShapeRef | tuple[float, float],
        width: float,
        mode: str = "straight",
    ) -> ShapeRef:
        x1, y1 = _as_xy(a1)
        x2, y2 = _as_xy(a2)
        # Embed Anchor endpoints slightly inward along (-nx, -ny) so flat-capped channels
        # joining curved boundaries (e.g. `w_in.right`) form a watertight union without tangent gaps.
        embed = max(2.0, min(float(width) * 0.25, 40.0))
        if isinstance(a1, Anchor) and (abs(a1.nx) > 1e-6 or abs(a1.ny) > 1e-6):
            n1 = math.hypot(a1.nx, a1.ny)
            x1 -= (a1.nx / n1) * embed
            y1 -= (a1.ny / n1) * embed
        if isinstance(a2, Anchor) and (abs(a2.nx) > 1e-6 or abs(a2.ny) > 1e-6):
            n2 = math.hypot(a2.nx, a2.ny)
            x2 -= (a2.nx / n2) * embed
            y2 -= (a2.ny / n2) * embed
        if mode == "straight":
            return self.channel((x1, y1), (x2, y2), width=width)
        if mode == "manhattan":
            xm = (x1 + x2) / 2.0
            return self.polyline_channel([(x1, y1), (xm, y1), (xm, y2), (x2, y2)], width=width, rounded=True)
        if mode == "smooth":
            dx = (x2 - x1) * 0.5
            return self.bezier_channel((x1, y1), (x1 + dx, y1), (x2 - dx, y2), (x2, y2), width=width)
        raise ValueError(f"Unsupported connect mode: {mode}")

    def connect_many_to_edge(
        self,
        anchors: Sequence[Anchor],
        target_edge: Anchor | ShapeRef,
        width: float,
        *,
        axis: str = "x",
        penetration: float = 20.0,
    ) -> list[ShapeRef]:
        """Connect multiple parallel branch outputs straight into a chamber edge without diagonal convergence."""
        tx, ty = _as_xy(target_edge)
        created: list[ShapeRef] = []
        for anc in anchors:
            if axis == "x":
                sign = 1.0 if tx >= anc.x else -1.0
                end = (tx + sign * penetration, anc.y)
            else:
                sign = 1.0 if ty >= anc.y else -1.0
                end = (anc.x, ty + sign * penetration)
            created.append(self.channel(anc, end, width=width))
        return created

    # --- Transforms & arrays ---

    def array_2d(
        self,
        obj: Any,
        count_x: int,
        count_y: int,
        pitch_x: float,
        pitch_y: float,
        *,
        add: bool = True,
    ) -> ShapeRef:
        base = _as_geom(obj)
        nx = max(1, int(count_x))
        ny = max(1, int(count_y))
        if nx * ny > 5000:
            raise ValueError(f"array_2d total copies ({nx * ny}) exceeds maximum 5,000")
        copies = [
            shp_translate(base, xoff=ix * pitch_x, yoff=iy * pitch_y)
            for ix in range(nx)
            for iy in range(ny)
        ]
        merged = unary_union(copies)
        ref = ShapeRef(geom=merged)
        if add:
            self._solids.append(merged)
        return ref

    def polar_array(
        self,
        obj: Any,
        count: int,
        center: Anchor | tuple[float, float] = (0.0, 0.0),
        *,
        add: bool = True,
    ) -> ShapeRef:
        cx, cy = _as_xy(center)
        base = _as_geom(obj)
        n = max(1, int(count))
        if n > 5000:
            raise ValueError(f"polar_array count ({n}) exceeds maximum 5,000")
        copies = [shp_rotate(base, 360.0 * i / n, origin=(cx, cy)) for i in range(n)]
        merged = unary_union(copies)
        ref = ShapeRef(geom=merged)
        if add:
            self._solids.append(merged)
        return ref

    def mirror(
        self,
        obj: Any,
        axis: str = "x",
        origin: float = 0.0,
        *,
        add: bool = True,
    ) -> ShapeRef:
        """Mirror a shape (and its semantic inlets/outlets anchors) across y=origin (`axis='x'`) or x=origin (`axis='y'`)."""
        base = _as_geom(obj)
        orig = float(origin)
        if axis == "x":
            mirrored = shp_scale(base, xfact=1.0, yfact=-1.0, origin=(0.0, orig))
            def _m_anchor(a: Anchor) -> Anchor:
                return Anchor(a.x, 2.0 * orig - a.y, a.nx, -a.ny, a.width)
        elif axis == "y":
            mirrored = shp_scale(base, xfact=-1.0, yfact=1.0, origin=(orig, 0.0))
            def _m_anchor(a: Anchor) -> Anchor:
                return Anchor(2.0 * orig - a.x, a.y, -a.nx, a.ny, a.width)
        else:
            raise ValueError("mirror axis must be 'x' or 'y'")
        inlets = [_m_anchor(a) for a in obj.inlets] if isinstance(obj, ShapeRef) else []
        outlets = [_m_anchor(a) for a in obj.outlets] if isinstance(obj, ShapeRef) else []
        diam = obj.diameter if isinstance(obj, ShapeRef) else None
        is_w = obj.is_well if isinstance(obj, ShapeRef) else False
        ref = ShapeRef(geom=mirrored, inlets=inlets, outlets=outlets, diameter=diam, is_well=is_w)
        if add:
            self._solids.append(mirrored)
            if is_w and diam and diam > 0:
                c = mirrored.centroid
                self._well_circles.append((self._active_layer, float(c.x), float(c.y), float(diam) / 2.0))
        return ref

    def mirror_layer(
        self,
        axis: str = "y",
        origin: float = 0.0,
    ) -> "ChipBuilder":
        """Mirror the ENTIRE active layer (all fluid solids, subtracted cuts/obstacles, and well masks)
        across x=origin (`axis='y'`, left-right) or y=origin (`axis='x'`, top-bottom).
        Guarantees 100% mathematical symmetry for symmetric microfluidic chips.
        """
        orig = float(origin)
        if axis == "x":
            xf, yf, pt = 1.0, -1.0, (0.0, orig)
        elif axis == "y":
            xf, yf, pt = -1.0, 1.0, (orig, 0.0)
        else:
            raise ValueError("mirror_layer axis must be 'x' or 'y'")

        if self._solids:
            mirrored_solids = [shp_scale(g, xfact=xf, yfact=yf, origin=pt) for g in list(self._solids)]
            self._solids.extend(mirrored_solids)
        if self._cuts:
            mirrored_cuts = [shp_scale(g, xfact=xf, yfact=yf, origin=pt) for g in list(self._cuts)]
            self._cuts.extend(mirrored_cuts)
        new_wells: list[tuple[str, float, float, float]] = []
        for lname, wx, wy, wr in self._well_circles:
            if lname == self._active_layer:
                mx = (2.0 * orig - wx) if axis == "y" else wx
                my = (2.0 * orig - wy) if axis == "x" else wy
                new_wells.append((lname, mx, my, wr))
        self._well_circles.extend(new_wells)
        return self

    # --- Mandatory Port Contract ---

    def _register_port(
        self,
        name: str,
        target: Anchor | ShapeRef | tuple[float, float],
        normal: tuple[float, float] | None,
        width: float | None,
    ) -> None:
        clean_name = str(name).strip()
        if not clean_name:
            raise ValueError("Port name cannot be empty")
        if clean_name in self._port_names:
            raise ValueError(f"Duplicate port name: {clean_name}")
        self._port_names.add(clean_name)

        cx, cy = _as_xy(target)
        if normal is not None:
            nx, ny = float(normal[0]), float(normal[1])
            norm = math.hypot(nx, ny)
            if norm < 1e-9:
                nx, ny = 0.0, 0.0
            else:
                nx, ny = nx / norm, ny / norm
            nz = 0.0
        elif isinstance(target, ShapeRef) and target.diameter is not None:
            nx, ny, nz = 0.0, 0.0, 1.0
        elif isinstance(target, Anchor) and (abs(target.nx) > 1e-9 or abs(target.ny) > 1e-9):
            norm = math.hypot(target.nx, target.ny)
            nx, ny, nz = target.nx / norm, target.ny / norm, 0.0
        else:
            nx, ny, nz = 0.0, 0.0, 1.0

        active_l = self._layers[self._active_layer]
        l_zb = float(active_l["z_bottom"])
        l_h = float(active_l["height"])
        l_zt = l_zb + l_h

        if isinstance(target, ShapeRef) and target.diameter is not None and nz == 1.0:
            area = math.pi * (target.diameter / 2.0) ** 2
            port_dict: dict[str, Any] = {
                "name": clean_name,
                "center_um": [round(cx, 4), round(cy, 4), round(l_zt, 4)],
                "normal": [0.0, 0.0, 1.0],
                "area_um2": round(area, 4),
                "diameter_um": round(target.diameter, 4),
                "layer": self._active_layer,
            }
        else:
            eff_w = float(width) if width is not None else (
                target.width if isinstance(target, Anchor) and target.width else 100.0
            )
            port_dict = {
                "name": clean_name,
                "center_um": [round(cx, 4), round(cy, 4), round(l_zb + l_h / 2.0, 4)],
                "normal": [round(nx, 6), round(ny, 6), round(nz, 6)],
                "area_um2": round(eff_w * l_h, 4),
                "layer": self._active_layer,
            }
        self._ports.append(port_dict)

    def mark_inlet(
        self,
        name: str,
        target: Anchor | ShapeRef | tuple[float, float],
        *,
        normal: tuple[float, float] | None = None,
        width: float | None = None,
    ) -> None:
        self._register_port(name, target, normal, width)

    def mark_outlet(
        self,
        name: str,
        target: Anchor | ShapeRef | tuple[float, float],
        *,
        normal: tuple[float, float] | None = None,
        width: float | None = None,
    ) -> None:
        self._register_port(name, target, normal, width)

    def attach_port(
        self,
        name: str,
        target: Anchor | ShapeRef | tuple[float, float],
        width: float = 400.0,
        length: float = 600.0,
        diameter: float = 1000.0,
        *,
        direction: str | tuple[float, float] = "auto",
        kind: str = "auto",
    ) -> ShapeRef:
        """Kernel syscall: attach a circular well + straight lead channel of exact net `length` (outside well rim)
        to `target`, and register it as inlet/outlet automatically. Eliminates manual well-center coordinate math."""
        tx, ty = _as_xy(target)
        w = float(width)
        net_len = float(length)
        diam = float(diameter)
        if w <= 0 or net_len < 0 or diam <= 0:
            raise ValueError(f"attach_port requires width>0, length>=0, diameter>0 (got w={w}, l={net_len}, d={diam})")

        lname = str(name).lower()
        is_out = (
            kind.lower() == "outlet"
            if kind.lower() in ("inlet", "outlet")
            else ("outlet" in lname or (lname.startswith("out") and "inlet" not in lname))
        )
        dir_map = {
            "left": (-1.0, 0.0),
            "right": (1.0, 0.0),
            "up": (0.0, 1.0),
            "down": (0.0, -1.0),
        }
        if isinstance(direction, (tuple, list)) and len(direction) == 2:
            dx, dy = float(direction[0]), float(direction[1])
            dl = math.hypot(dx, dy)
            if dl < 1e-6:
                raise ValueError("attach_port direction vector cannot be zero")
            dx, dy = dx / dl, dy / dl
        elif isinstance(direction, str) and direction.lower() in dir_map:
            dx, dy = dir_map[direction.lower()]
        elif isinstance(target, Anchor) and math.hypot(target.nx, target.ny) > 1e-6:
            dl = math.hypot(target.nx, target.ny)
            dx, dy = target.nx / dl, target.ny / dl
        else:
            dx, dy = (1.0, 0.0) if is_out else (-1.0, 0.0)

        r = diam / 2.0
        well_cx = tx + dx * (net_len + r)
        well_cy = ty + dy * (net_len + r)
        embed = min(max(10.0, w * 0.25), 50.0)
        self.channel((tx - dx * embed, ty - dy * embed), (well_cx, well_cy), width=w, cap="flat")
        w_ref = self.well(diameter=diam, center=(well_cx, well_cy))
        if is_out:
            self.mark_outlet(name, w_ref)
        else:
            self.mark_inlet(name, w_ref)
        return w_ref

    def manifold_collector(
        self,
        anchors: Sequence[Anchor | ShapeRef | tuple[float, float]],
        width: float,
        *,
        branch_width: float | None = None,
        offset: float = 0.0,
        direction: str = "right",
        end_margin: float | None = None,
    ) -> ShapeRef:
        """Kernel syscall: collect N parallel branch endpoints into a single constant-width bus manifold
        (zero corner notches, guaranteed overlap) and expose `.outlets[0]` at the outer midpoint."""
        pts = [_as_xy(a) for a in anchors]
        if not pts:
            raise ValueError("manifold_collector requires at least 1 anchor")
        w = float(width)
        if w <= 0:
            raise ValueError("manifold_collector width must be > 0")
        d = str(direction).strip().lower()
        if d not in ("right", "left", "up", "down"):
            raise ValueError("manifold_collector direction must be 'right', 'left', 'up', or 'down'")
        bw = float(branch_width) if branch_width is not None else (
            float(anchors[0].width) if isinstance(anchors[0], Anchor) and anchors[0].width else min(w * 0.25, 50.0)
        )
        margin = float(end_margin) if end_margin is not None else max(bw * 0.5, 10.0)
        off = max(0.0, float(offset))

        if d in ("right", "left"):
            sign = 1.0 if d == "right" else -1.0
            base_x = max(p[0] for p in pts) if d == "right" else min(p[0] for p in pts)
            bus_inner_x = base_x + sign * off
            bus_cx = bus_inner_x + sign * (w / 2.0)
            bus_outer_x = bus_inner_x + sign * w
            ys = [p[1] for p in pts]
            y_min, y_max = min(ys), max(ys)
            mid_y = 0.5 * (y_min + y_max)
            bus_h = max(w, (y_max - y_min) + 2.0 * margin)
            # Connect each anchor cleanly into the bus bar (with tiny backward overlap for watertight flat joins)
            for px, py in pts:
                self.channel((px - sign * 5.0, py), (bus_cx, py), width=bw, cap="flat")
            ref = self.rect(width=w, height=bus_h, center=(bus_cx, mid_y))
            out_anchor = Anchor(bus_outer_x, mid_y, sign, 0.0, w)
            in_anchor = Anchor(bus_inner_x, mid_y, -sign, 0.0, w)
        else:
            sign = 1.0 if d == "up" else -1.0
            base_y = max(p[1] for p in pts) if d == "up" else min(p[1] for p in pts)
            bus_inner_y = base_y + sign * off
            bus_cy = bus_inner_y + sign * (w / 2.0)
            bus_outer_y = bus_inner_y + sign * w
            xs = [p[0] for p in pts]
            x_min, x_max = min(xs), max(xs)
            mid_x = 0.5 * (x_min + x_max)
            bus_w = max(w, (x_max - x_min) + 2.0 * margin)
            for px, py in pts:
                self.channel((px, py - sign * 5.0), (px, bus_cy), width=bw, cap="flat")
            ref = self.rect(width=bus_w, height=w, center=(mid_x, bus_cy))
            out_anchor = Anchor(mid_x, bus_outer_y, 0.0, sign, w)
            in_anchor = Anchor(mid_x, bus_inner_y, 0.0, -sign, w)

        ref.inlets = [in_anchor]
        ref.outlets = [out_anchor]
        return ref

    # --- Finalize ---

    def _extract_polys(self, domain: Any) -> list[Polygon]:
        polys: list[Polygon] = []
        if isinstance(domain, Polygon):
            if domain.area > 1e-3:
                polys = [domain]
        elif isinstance(domain, MultiPolygon):
            polys = [p for p in domain.geoms if p.area > 1e-3]
        else:
            for g in getattr(domain, "geoms", []):
                if isinstance(g, Polygon) and g.area > 1e-3:
                    polys.append(g)
        polys.sort(key=lambda p: p.area, reverse=True)
        return polys

    @property
    def annotations(self) -> list[dict[str, Any]]:
        return list(self._annotations)

    def annotate_dim(
        self,
        p1: Anchor | ShapeRef | tuple[float, float] | list[float],
        p2: Anchor | ShapeRef | tuple[float, float] | list[float],
        label: str | None = None,
        *,
        offset: float = 0.0,
    ) -> "ChipBuilder":
        """Add a non-fluid linear dimension annotation (never affects fluid geometry or COMSOL)."""
        if len(self._annotations) >= 64:
            return self
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        dist = math.hypot(x2 - x1, y2 - y1)
        if not math.isfinite(dist) or dist < 1e-6:
            return self
        if label is None or not str(label).strip():
            text = f"{int(round(dist))} um" if abs(dist - round(dist)) < 0.05 else f"{dist:.1f} um"
        else:
            text = str(label).strip()[:48]
        self._annotations.append({
            "kind": "linear",
            "p1": [round(x1, 3), round(y1, 3)],
            "p2": [round(x2, 3), round(y2, 3)],
            "offset": round(float(offset), 3),
            "value_um": round(dist, 3),
            "label": text,
        })
        return self

    def annotate_angle(
        self,
        vertex: Anchor | ShapeRef | tuple[float, float] | list[float],
        p1: Anchor | ShapeRef | tuple[float, float] | list[float],
        p2: Anchor | ShapeRef | tuple[float, float] | list[float],
        label: str | None = None,
        *,
        radius: float = 25.0,
    ) -> "ChipBuilder":
        """Add a non-fluid angle annotation at `vertex` between rays `vertex->p1` and `vertex->p2`."""
        if len(self._annotations) >= 64:
            return self
        vx, vy = _as_xy(vertex)
        x1, y1 = _as_xy(p1)
        x2, y2 = _as_xy(p2)
        a1 = math.atan2(y1 - vy, x1 - vx)
        a2 = math.atan2(y2 - vy, x2 - vx)
        diff = abs(a2 - a1) % (2.0 * math.pi)
        if diff > math.pi:
            diff = 2.0 * math.pi - diff
        deg = math.degrees(diff)
        if not math.isfinite(deg) or deg < 0.1:
            return self
        if label is None or not str(label).strip():
            text = f"{int(round(deg))} deg" if abs(deg - round(deg)) < 0.05 else f"{deg:.1f} deg"
        else:
            text = str(label).strip()[:48]
        self._annotations.append({
            "kind": "angle",
            "vertex": [round(vx, 3), round(vy, 3)],
            "p1": [round(x1, 3), round(y1, 3)],
            "p2": [round(x2, 3), round(y2, 3)],
            "radius": round(max(2.0, float(radius)), 3),
            "value_deg": round(deg, 2),
            "label": text,
        })
        return self

    def _synthesize_feature_annotations(self, ports: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Deterministically synthesize complete engineering dimensions from the recorded Feature Tree.

        Manual `chip.dim()` / `chip.dim_angle()` annotations always take precedence and are marked
        `recommended=True`. Missing distinct feature classes (tree stages, branch pitch, tapers,
        slits, chambers, obstacles/angles, pillars) are auto-synthesized on the central canonical
        branch so users get 100% coverage with zero LLM token cost and full toggle control.
        """
        out: list[dict[str, Any]] = []
        for idx, ann in enumerate(self._annotations):
            item = dict(ann)
            item.setdefault("id", f"manual-{idx}")
            item.setdefault("auto", False)
            item.setdefault("recommended", True)
            item.setdefault("category", "manual")
            out.append(item)

        if not self._features:
            return out

        def _fmt(v: float) -> str:
            return f"{int(round(v))}" if abs(v - round(v)) < 0.05 else f"{round(v, 1):g}"

        # Collect existing port lead segments so we don't duplicate W×L lead dimensions
        lead_segs: list[tuple[float, float, float, float]] = []
        for p in ports:
            seg = p.get("lead_segment_um")
            if isinstance(seg, list) and len(seg) == 2:
                lead_segs.append((float(seg[0][0]), float(seg[0][1]), float(seg[1][0]), float(seg[1][1])))

        def _near_port_lead(p1: tuple[float, float], p2: tuple[float, float]) -> bool:
            mx, my = (p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5
            for lx1, ly1, lx2, ly2 in lead_segs:
                lmx, lmy = (lx1 + lx2) * 0.5, (ly1 + ly2) * 0.5
                lspan = math.hypot(lx2 - lx1, ly2 - ly1)
                if math.hypot(mx - lmx, my - lmy) <= max(60.0, lspan * 0.6):
                    return True
            return False

        def _covered_linear(p1: tuple[float, float], p2: tuple[float, float]) -> bool:
            dx = abs(p2[0] - p1[0])
            dy = abs(p2[1] - p1[1])
            L = math.hypot(dx, dy)
            is_v = dy >= dx
            mx, my = (p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5
            for ex in out:
                if ex.get("kind") not in ("dim", "linear"):
                    continue
                ep1 = ex.get("p1") or [0.0, 0.0]
                ep2 = ex.get("p2") or [0.0, 0.0]
                edx = abs(float(ep2[0]) - float(ep1[0]))
                edy = abs(float(ep2[1]) - float(ep1[1]))
                eL = math.hypot(edx, edy)
                if (edy >= edx) != is_v:
                    continue
                if abs(eL - L) <= max(1.5, 0.06 * max(eL, L)):
                    emx = (float(ep1[0]) + float(ep2[0])) * 0.5
                    emy = (float(ep1[1]) + float(ep2[1])) * 0.5
                    if L >= 500.0 or math.hypot(mx - emx, my - emy) <= max(80.0, L * 1.8):
                        return True
            return False

        def _covered_angle(deg: float) -> bool:
            for ex in out:
                if ex.get("kind") == "angle":
                    ed = float(ex.get("value_deg") or 0.0)
                    if abs(ed - deg) <= 2.0:
                        return True
            return False

        auto_idx = 0

        def _add_dim(
            p1: tuple[float, float],
            p2: tuple[float, float],
            label: str,
            *,
            offset: float = 0.0,
            recommended: bool = True,
            category: str = "feature",
        ) -> None:
            nonlocal auto_idx
            if len(out) >= 48:
                return
            dist = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
            if not math.isfinite(dist) or dist < 1.0:
                return
            if _covered_linear(p1, p2):
                return
            auto_idx += 1
            out.append({
                "id": f"auto-{category}-{auto_idx}",
                "kind": "dim",
                "p1": [round(p1[0], 3), round(p1[1], 3)],
                "p2": [round(p2[0], 3), round(p2[1], 3)],
                "length_um": round(dist, 2),
                "label": label[:48],
                "offset": round(float(offset), 2),
                "layer": "DIMENSIONS",
                "auto": True,
                "recommended": recommended,
                "category": category,
            })

        def _add_angle(
            vertex: tuple[float, float],
            p1: tuple[float, float],
            p2: tuple[float, float],
            label: str,
            *,
            radius: float = 25.0,
            deg: float = 60.0,
            recommended: bool = True,
        ) -> None:
            nonlocal auto_idx
            if len(out) >= 48 or _covered_angle(deg):
                return
            auto_idx += 1
            out.append({
                "id": f"auto-angle-{auto_idx}",
                "kind": "angle",
                "vertex": [round(vertex[0], 3), round(vertex[1], 3)],
                "p1": [round(p1[0], 3), round(p1[1], 3)],
                "p2": [round(p2[0], 3), round(p2[1], 3)],
                "radius": round(max(6.0, float(radius)), 2),
                "value_deg": round(deg, 2),
                "label": label[:48],
                "auto": True,
                "recommended": recommended,
                "category": "angle",
            })

        ys_all: list[float] = []
        for f in self._features:
            if "cy" in f:
                ys_all.append(float(f["cy"]))
            elif "y0" in f:
                ys_all.append(float(f["y0"]))
            elif "p1" in f and "p2" in f:
                ys_all.append((float(f["p1"][1]) + float(f["p2"][1])) * 0.5)
        mid_y = (min(ys_all) + max(ys_all)) * 0.5 if ys_all else 0.0

        # 1. Bifurcation tree features
        for f in self._features:
            if f.get("kind") != "bifurcation_tree":
                continue
            leaf_ys = f.get("leaf_ys") or []
            x0, x_end = float(f["x0"]), float(f["x_end"])
            leaf_w = float(f.get("leaf_w") or 50.0)
            pitch = float(f.get("leaf_pitch") or 100.0)
            if leaf_ys:
                top_y = max(leaf_ys) + leaf_w * 0.5
                bot_y = min(leaf_ys) - leaf_w * 0.5
                _add_dim(
                    (min(x0, x_end), top_y),
                    (max(x0, x_end), top_y),
                    f"分流树总长 {_fmt(abs(x_end - x0))} μm",
                    offset=80.0,
                    recommended=True,
                    category="macro",
                )
                _add_dim(
                    (x_end, bot_y),
                    (x_end, top_y),
                    f"{f['n_leaves']}路阵列跨度 {_fmt(top_y - bot_y)} μm",
                    offset=-90.0,
                    recommended=True,
                    category="macro",
                )
                if len(leaf_ys) >= 2:
                    ci = min(range(len(leaf_ys) - 1), key=lambda i: abs((leaf_ys[i] + leaf_ys[i + 1]) * 0.5 - mid_y))
                    _add_dim(
                        (x_end, min(leaf_ys[ci], leaf_ys[ci + 1])),
                        (x_end, max(leaf_ys[ci], leaf_ys[ci + 1])),
                        f"分支中心距 {_fmt(pitch)} μm",
                        offset=-max(18.0, leaf_w * 0.4),
                        recommended=True,
                        category="feature",
                    )
            seen_stage_w: set[float] = set()
            for st in f.get("stages") or []:
                lvl = int(st["level"])
                sw = float(st["width"])
                sx, sy = float(st["x"]), float(st["y"])
                sal = float(st.get("arm_len") or 0.0)
                if lvl == 0:
                    continue
                rw = round(sw, 1)
                if rw not in seen_stage_w:
                    seen_stage_w.add(rw)
                    _add_dim(
                        (sx, sy - sw * 0.5),
                        (sx, sy + sw * 0.5),
                        f"第{lvl}级宽 {_fmt(sw)} μm",
                        offset=-max(12.0, sw * 0.35),
                        recommended=False,
                        category="stage",
                    )
                if lvl == int(f["levels"]) and sal >= 20.0:
                    _add_dim(
                        (sx - sal * 0.5, sy + sw * 0.5),
                        (sx + sal * 0.5, sy + sw * 0.5),
                        f"树支段长 {_fmt(sal)} μm",
                        offset=max(14.0, sw * 0.4),
                        recommended=False,
                        category="stage",
                    )

        # 2. Tapers (use true tangent/normal vectors so vertical & oblique tapers align accurately)
        taper_groups: dict[tuple[float, float, float], list[dict[str, Any]]] = {}
        for f in self._features:
            if f.get("kind") == "taper":
                key = (round(float(f["len"]), 1), round(float(f["ws"]), 1), round(float(f["we"]), 1))
                taper_groups.setdefault(key, []).append(f)
        for (_, ws, we), grp in taper_groups.items():
            rep = min(grp, key=lambda g: abs((g["p1"][1] + g["p2"][1]) * 0.5 - mid_y))
            p1, p2 = rep["p1"], rep["p2"]
            tlen = math.hypot(p2[0] - p1[0], p2[1] - p1[1]) or 1.0
            nx, ny = -(p2[1] - p1[1]) / tlen, (p2[0] - p1[0]) / tlen
            w_max = max(ws, we)
            _add_dim(
                (p1[0] + nx * w_max * 0.5, p1[1] + ny * w_max * 0.5),
                (p2[0] + nx * w_max * 0.5, p2[1] + ny * w_max * 0.5),
                f"收缩过渡长 {_fmt(rep['len'])} μm",
                offset=max(12.0, w_max * 0.3),
                recommended=True,
                category="feature",
            )

        # 3. Rectangular chambers
        rect_groups: dict[tuple[float, float], list[dict[str, Any]]] = {}
        for f in self._features:
            if f.get("kind") == "rect":
                key = (round(float(f["w"]), 1), round(float(f["h"]), 1))
                rect_groups.setdefault(key, []).append(f)
        for (rw, rh), grp in rect_groups.items():
            rep = min(grp, key=lambda g: abs(float(g["cy"]) - mid_y))
            cx, cy = float(rep["cx"]), float(rep["cy"])
            _add_dim(
                (cx - rw * 0.5, cy + rh * 0.5),
                (cx + rw * 0.5, cy + rh * 0.5),
                f"腔室长 {_fmt(rw)} μm",
                offset=max(12.0, rh * 0.35),
                recommended=True,
                category="feature",
            )
            _add_dim(
                (cx + rw * 0.5, cy - rh * 0.5),
                (cx + rw * 0.5, cy + rh * 0.5),
                f"腔室宽 {_fmt(rh)} μm",
                offset=-max(12.0, rw * 0.18),
                recommended=True,
                category="feature",
            )

        # 4. Channels (true tangent/normal vectors for horizontal, vertical, and oblique arms)
        ch_groups: dict[tuple[float, float, bool], list[dict[str, Any]]] = {}
        for f in self._features:
            if f.get("kind") == "channel":
                p1, p2 = f["p1"], f["p2"]
                if _near_port_lead(p1, p2):
                    continue
                is_v = abs(p2[1] - p1[1]) > abs(p2[0] - p1[0])
                key = (round(float(f["len"]), 1), round(float(f["w"]), 1), is_v)
                ch_groups.setdefault(key, []).append(f)
        sorted_ch = sorted(ch_groups.items(), key=lambda kv: (kv[0][1], kv[0][0]))
        for idx_c, ((clen, cw, _), grp) in enumerate(sorted_ch[:4]):
            rep = min(grp, key=lambda g: abs((g["p1"][1] + g["p2"][1]) * 0.5 - mid_y))
            p1, p2 = rep["p1"], rep["p2"]
            # Canonicalize direction so outward normal points consistently (+Y for horizontal, -X/+X predictable)
            if abs(p2[0] - p1[0]) >= abs(p2[1] - p1[1]) and p1[0] > p2[0]:
                p1, p2 = p2, p1
            elif abs(p2[1] - p1[1]) > abs(p2[0] - p1[0]) and p1[1] > p2[1]:
                p1, p2 = p2, p1
            seg_l = math.hypot(p2[0] - p1[0], p2[1] - p1[1]) or 1.0
            nx, ny = -(p2[1] - p1[1]) / seg_l, (p2[0] - p1[0]) / seg_l
            mx, my = (p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5
            is_primary = idx_c == 0
            tag = "窄缝" if cw <= 25.0 else "通道"
            _add_dim(
                (p1[0] - nx * cw * 0.5, p1[1] - ny * cw * 0.5),
                (p2[0] - nx * cw * 0.5, p2[1] - ny * cw * 0.5),
                f"{tag}长 {_fmt(clen)} μm",
                offset=-max(12.0, cw * 0.8),
                recommended=is_primary,
                category="feature",
            )
            _add_dim(
                (mx - nx * cw * 0.5, my - ny * cw * 0.5),
                (mx + nx * cw * 0.5, my + ny * cw * 0.5),
                f"{tag}宽 {_fmt(cw)} μm",
                offset=-max(12.0, clen * 0.4),
                recommended=is_primary,
                category="feature",
            )

        # 5. Polygon obstacles
        obs_groups: dict[tuple[int, float, float], list[dict[str, Any]]] = {}
        for f in self._features:
            if f.get("kind") == "obstacle_poly":
                b = f["bounds"]
                key = (len(f["pts"]), round(b[2] - b[0], 1), round(b[3] - b[1], 1))
                obs_groups.setdefault(key, []).append(f)
        for (n_v, bw, bh), grp in obs_groups.items():
            rep = min(grp, key=lambda g: abs((g["bounds"][1] + g["bounds"][3]) * 0.5 - mid_y))
            minx, miny, maxx, maxy = rep["bounds"]
            _add_dim(
                (maxx, miny),
                (maxx, maxy),
                f"障碍物宽 {_fmt(bh)} μm",
                offset=-max(10.0, bw * 0.5),
                recommended=True,
                category="feature",
            )
            _add_dim(
                (minx, miny),
                (maxx, miny),
                f"障碍物长 {_fmt(bw)} μm",
                offset=-max(10.0, bh * 0.5),
                recommended=False,
                category="feature",
            )
            pts = rep["pts"]
            if n_v == 3:
                best_ang = (180.0, pts[0], pts[1], pts[2])
                for i in range(3):
                    v = pts[i]
                    a, b = pts[(i + 1) % 3], pts[(i + 2) % 3]
                    v1 = (a[0] - v[0], a[1] - v[1])
                    v2 = (b[0] - v[0], b[1] - v[1])
                    n1, n2 = math.hypot(*v1), math.hypot(*v2)
                    if n1 > 1e-6 and n2 > 1e-6:
                        cos_t = max(-1.0, min(1.0, (v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2)))
                        deg = math.degrees(math.acos(cos_t))
                        if deg < best_ang[0]:
                            best_ang = (deg, v, a, b)
                if 5.0 <= best_ang[0] <= 150.0:
                    _add_angle(
                        best_ang[1],
                        best_ang[2],
                        best_ang[3],
                        f"楔角 {_fmt(best_ang[0])}°",
                        radius=max(12.0, min(bw, bh) * 1.1),
                        deg=best_ang[0],
                        recommended=True,
                    )

        # 6. Pillars & support pillars
        pillar_groups: dict[float, list[dict[str, Any]]] = {}
        for f in self._features:
            if f.get("kind") in ("pillar", "support_pillars"):
                pillar_groups.setdefault(round(float(f["d"]), 1), []).append(f)
        for pd, grp in pillar_groups.items():
            rep = min(grp, key=lambda g: abs(float(g["cy"]) - mid_y))
            cx, cy = float(rep["cx"]), float(rep["cy"])
            _add_dim(
                (cx - pd * 0.5, cy),
                (cx + pd * 0.5, cy),
                f"微柱 Ø{_fmt(pd)} μm",
                offset=max(10.0, pd * 0.6),
                recommended=True,
                category="feature",
            )
            if rep.get("kind") == "support_pillars" and rep.get("pitch"):
                pp = float(rep["pitch"])
                _add_dim(
                    (cx, cy),
                    (cx + pp, cy),
                    f"微柱间距 {_fmt(pp)} μm",
                    offset=-max(12.0, pd * 0.7),
                    recommended=False,
                    category="feature",
                )

        return out

    def build_full(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
        shapes, ports = self.build_shapes_and_ports()
        annotations = self._synthesize_feature_annotations(ports)
        return shapes, ports, annotations

    def build_bundle(
        self,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
        shapes, ports = self.build_shapes_and_ports()
        annotations = self._synthesize_feature_annotations(ports)
        return shapes, ports, annotations, list(self._param_defs)

    @staticmethod
    def _measure_cross_section_width(
        poly: Polygon,
        x: float,
        y: float,
        px: float,
        py: float,
        half_span: float = 2000.0,
    ) -> float | None:
        """Measure fluid channel width through (x, y) along perpendicular unit vector (px, py)."""
        pt = Point(x, y)
        if not poly.contains(pt):
            return None
        line = LineString([(x - px * half_span, y - py * half_span), (x + px * half_span, y + py * half_span)])
        inter = poly.intersection(line)
        if inter.is_empty:
            return None
        segs = [inter] if isinstance(inter, LineString) else [
            g for g in getattr(inter, "geoms", []) if isinstance(g, LineString)
        ]
        for seg in segs:
            if seg.distance(pt) <= 1e-3:
                return float(seg.length)
        return None

    def _enrich_ports_with_leads(
        self,
        layer_polys: dict[str, list[Polygon]],
        ports: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        """Deterministically measure connecting lead channel width & straight length for each port."""
        enriched: list[dict[str, Any]] = []
        for p in ports:
            out = dict(p)
            try:
                center = out.get("center_um") or [0.0, 0.0]
                cx, cy = float(center[0]), float(center[1])
                diam = float(out.get("diameter_um") or out.get("port_diameter_um") or 0.0)
                r = diam / 2.0 if diam > 0 else 0.0
                layer_name = str(out.get("layer") or "main")
                candidates = layer_polys.get(layer_name) or [
                    poly for plist in layer_polys.values() for poly in plist
                ]
                pt_c = Point(cx, cy)
                target_poly = next((poly for poly in candidates if poly.distance(pt_c) <= max(r + 25.0, 25.0)), None)
                if target_poly is None:
                    enriched.append(out)
                    continue

                # Measure exterior channel walls (ignoring interior support-pillar holes inside wide leads)
                shell_poly = Polygon(target_poly.exterior)
                if not shell_poly.is_valid:
                    shell_poly = shell_poly.buffer(0)
                b = shell_poly.bounds
                max_span = max(b[2] - b[0], b[3] - b[1], 1000.0)
                half_span = max(2000.0, min(10000.0, max_span * 0.5))

                normal = out.get("normal") or [0.0, 0.0, 1.0]
                nx, ny = float(normal[0]), float(normal[1])
                probe_offset = r + max(25.0, min(80.0, r * 0.16))
                if r <= 0 and math.hypot(nx, ny) > 0.5:
                    nlen = math.hypot(nx, ny)
                    dirs: list[tuple[float, float]] = [(-nx / nlen, -ny / nlen)]
                else:
                    # Detect actual exit directions (supports both orthogonal and oblique Y-junctions)
                    dirs = [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)]
                    ring = Point(cx, cy).buffer(probe_offset, quad_segs=16).boundary
                    arc_inter = shell_poly.intersection(ring)
                    arcs = [arc_inter] if isinstance(arc_inter, LineString) else [
                        g for g in getattr(arc_inter, "geoms", []) if isinstance(g, LineString)
                    ]
                    for arc in arcs:
                        mid = arc.interpolate(0.5, normalized=True)
                        vx, vy = mid.x - cx, mid.y - cy
                        vl = math.hypot(vx, vy)
                        if vl > 1e-3:
                            dirs.append((vx / vl, vy / vl))

                best_dir: tuple[float, float] | None = None
                best_w0: float | None = None
                for dx, dy in dirs:
                    px_perp, py_perp = -dy, dx
                    w = self._measure_cross_section_width(
                        shell_poly,
                        cx + dx * probe_offset,
                        cy + dy * probe_offset,
                        px_perp,
                        py_perp,
                        half_span=half_span,
                    )
                    if w is not None and w > 1.0 and w < 2.0 * half_span - 2.0:
                        if best_w0 is None or w < best_w0:
                            best_w0 = w
                            best_dir = (dx, dy)

                max_lead_w = max(diam * 1.5, 1800.0) if diam > 0 else 2500.0
                if best_dir is not None and best_w0 is not None and best_w0 <= max_lead_w:
                    dx, dy = best_dir
                    px_perp, py_perp = -dy, dx
                    step = max(20.0, min(60.0, best_w0 * 0.25))
                    # Re-anchor baseline slightly further out to clear well-to-channel fillets
                    s_base = r + max(35.0, min(120.0, best_w0 * 0.35))
                    w_base = self._measure_cross_section_width(
                        shell_poly, cx + dx * s_base, cy + dy * s_base, px_perp, py_perp, half_span=half_span
                    )
                    w0 = w_base if (w_base is not None and w_base <= best_w0 * 1.15) else best_w0
                    tol = max(12.0, 0.16 * w0)
                    max_dist = min(50_000.0, max_span + r)
                    max_steps = max(180, int(max_dist / step) + 2)
                    s_cur = probe_offset
                    s_last = probe_offset
                    for _ in range(max_steps):
                        w_cur = self._measure_cross_section_width(
                            shell_poly, cx + dx * s_cur, cy + dy * s_cur, px_perp, py_perp, half_span=half_span
                        )
                        if w_cur is None or abs(w_cur - w0) > tol:
                            break
                        s_last = s_cur
                        s_cur += step
                    # Fine binary refinement between s_last and s_cur
                    lo_s, hi_s = s_last, s_cur
                    for _ in range(5):
                        mid = 0.5 * (lo_s + hi_s)
                        w_mid = self._measure_cross_section_width(
                            shell_poly, cx + dx * mid, cy + dy * mid, px_perp, py_perp, half_span=half_span
                        )
                        if w_mid is not None and abs(w_mid - w0) <= tol:
                            lo_s = mid
                        else:
                            hi_s = mid
                    lead_len = lo_s - r
                    if lead_len >= 20.0:
                        out["lead_width_um"] = round(w0, 1)
                        out["lead_length_um"] = round(lead_len, 1)
                        out["lead_segment_um"] = [
                            [round(cx + dx * r, 1), round(cy + dy * r, 1)],
                            [round(cx + dx * lo_s, 1), round(cy + dy * lo_s, 1)],
                        ]
            except Exception:
                pass
            enriched.append(out)
        return enriched

    def build_shapes_and_ports(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        populated_layers = [self._layers[name] for name in self._layer_order if self._layers[name]["solids"]]
        if not populated_layers:
            raise ValueError("Script produced an empty chip (no fluid geometry added)")

        is_multilayer = len(populated_layers) > 1 or populated_layers[0]["name"] != "main" or bool(self._vias)
        shapes: list[dict[str, Any]] = []
        layer_polys: dict[str, list[Polygon]] = {}
        all_bounds: list[tuple[float, float, float, float]] = []
        max_z_top = 0.0

        for lmeta in populated_layers:
            domain = unary_union(lmeta["solids"])
            if not domain.is_valid:
                domain = domain.buffer(0)

            # Apply explicit vertex-level fillet BEFORE subtracting micropillars/cuts so:
            # 1) sharp obstacles (wedges/pillars) remain crisp,
            # 2) unlike morphological closing `buffer(+r).buffer(-r)`, adjacent parallel channels
            #    separated by walls < 2*r NEVER fuse together and narrow throats are NEVER swallowed!
            if self.fillet_radius_um and self.fillet_radius_um > 0 and lmeta["kind"] == "fluid":
                r = float(self.fillet_radius_um)
                try:
                    filleted_polys: list[Polygon] = []
                    for p in self._extract_polys(domain):
                        new_ext = _adaptive_fillet_ring(
                            list(p.exterior.coords),
                            max_radius=r,
                            ratio=0.4,
                            min_radius=1.0,
                        )
                        new_holes = []
                        for ring in p.interiors:
                            if Polygon(ring).area <= 1e-3:
                                continue
                            fh = _adaptive_fillet_ring(
                                list(ring.coords),
                                max_radius=r,
                                ratio=0.4,
                                min_radius=1.0,
                            )
                            new_holes.append(fh if len(fh) >= 3 else list(ring.coords))
                        cand = Polygon(new_ext, new_holes) if len(new_ext) >= 3 else p
                        if cand.is_valid and not cand.is_empty and cand.area > p.area * 0.5:
                            filleted_polys.append(cand)
                        else:
                            # Fallback to original polygon if filleting caused self-intersection
                            filleted_polys.append(p)
                    if filleted_polys:
                        domain = unary_union(filleted_polys)
                except Exception:
                    pass

            if lmeta["cuts"]:
                domain = domain.difference(unary_union(lmeta["cuts"]))
                if not domain.is_valid:
                    domain = domain.buffer(0)
            if domain.is_empty:
                raise ValueError(f"Boolean operations resulted in an empty domain on layer '{lmeta['name']}'")

            polys = self._extract_polys(domain)
            if not polys:
                raise ValueError(f"Failed to extract valid 2D polygons on layer '{lmeta['name']}'")
            if lmeta["kind"] == "fluid":
                layer_polys.setdefault(lmeta["name"], []).extend(polys)

            zb = round(float(lmeta["z_bottom"]), 4)
            zt = round(zb + float(lmeta["height"]), 4)
            max_z_top = max(max_z_top, zt)
            for poly in polys:
                all_bounds.append(poly.bounds)
                raw_ext = list(poly.exterior.coords)
                if self._adaptive_fillet_cfg and lmeta["kind"] == "fluid":
                    raw_ext = _adaptive_fillet_ring(
                        raw_ext,
                        max_radius=self._adaptive_fillet_cfg["max_radius"],
                        ratio=self._adaptive_fillet_cfg["ratio"],
                        min_radius=self._adaptive_fillet_cfg["min_radius"],
                    )
                    raw_holes = [
                        list(ring.coords)
                        for ring in poly.interiors
                        if Polygon(ring).area > 1e-3
                    ]
                    if len(raw_ext) < 3:
                        raw_ext = list(poly.exterior.coords)
                    else:
                        chk = Polygon(raw_ext, raw_holes)
                        if not chk.is_valid or chk.is_empty:
                            raw_ext = list(poly.exterior.coords)
                ext = _clean_ring(raw_ext, ccw=True)
                holes = [
                    _clean_ring(list(ring.coords), ccw=False)
                    for ring in poly.interiors
                    if Polygon(ring).area > 1e-3
                ]
                if len(ext) >= 3:
                    entry: dict[str, Any] = {"exterior": ext, "holes": holes}
                    if is_multilayer:
                        entry.update(
                            layer=lmeta["name"],
                            z_bottom=zb,
                            z_top=zt,
                            kind=lmeta["kind"],
                            color=lmeta["color"],
                        )
                    shapes.append(entry)

        # Vertical interconnecting vias
        for via in self._vias:
            fl = self._layers[via["from_layer"]]
            tl = self._layers[via["to_layer"]]
            v_zb = round(min(float(fl["z_bottom"]), float(tl["z_bottom"])), 4)
            v_zt = round(max(float(fl["z_bottom"]) + float(fl["height"]), float(tl["z_bottom"]) + float(tl["height"])), 4)
            max_z_top = max(max_z_top, v_zt)
            ext = _clean_ring(list(via["geom"].exterior.coords), ccw=True)
            if len(ext) >= 3:
                shapes.append({
                    "exterior": ext,
                    "holes": [],
                    "layer": "VIA",
                    "z_bottom": v_zb,
                    "z_top": v_zt,
                    "kind": "via",
                    "color": "#f97316",
                    "from_layer": via["from_layer"],
                    "to_layer": via["to_layer"],
                })

        # Lithography / bonding alignment crosses at the 4 corners
        if self._alignment_spec and all_bounds:
            minx = min(b[0] for b in all_bounds)
            miny = min(b[1] for b in all_bounds)
            maxx = max(b[2] for b in all_bounds)
            maxy = max(b[3] for b in all_bounds)
            m = self._alignment_spec["margin"]
            sz = self._alignment_spec["size"]
            lw = self._alignment_spec["line_width"]
            corners = [
                (minx - m, miny - m),
                (maxx + m, miny - m),
                (minx - m, maxy + m),
                (maxx + m, maxy + m),
            ]
            for cx, cy in corners:
                h_bar = _rounded_rect(cx, cy, sz, lw, 0.0)
                v_bar = _rounded_rect(cx, cy, lw, sz, 0.0)
                cross = unary_union([h_bar, v_bar])
                for poly in self._extract_polys(cross):
                    ext = _clean_ring(list(poly.exterior.coords), ccw=True)
                    if len(ext) >= 3:
                        shapes.append({
                            "exterior": ext,
                            "holes": [],
                            "layer": "ALIGNMENT",
                            "z_bottom": 0.0,
                            "z_top": round(max(max_z_top, self.channel_height_um), 4),
                            "kind": "alignment",
                            "color": "#64748b",
                        })

        if not shapes:
            raise ValueError("Failed to extract valid 2D fluid polygons")
        enriched_ports = self._enrich_ports_with_leads(layer_polys, list(self._ports))
        return shapes, enriched_ports
