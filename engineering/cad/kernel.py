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
        return ShapeRef(
            geom=shp_translate(self.geom, xoff=dx, yoff=dy),
            inlets=[a.offset(dx, dy) for a in self.inlets],
            outlets=[a.offset(dx, dy) for a in self.outlets],
            diameter=self.diameter,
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

    def __init__(self, channel_height_um: float = 100.0, fillet_radius_um: float | None = None):
        self.channel_height_um: float = float(channel_height_um)
        self.fillet_radius_um: float | None = float(fillet_radius_um) if fillet_radius_um else None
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
        self._annotations: list[dict[str, Any]] = []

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

    def set_fillet(self, radius_um: float | None) -> "ChipBuilder":
        if radius_um is None or radius_um <= 0:
            self.fillet_radius_um = None
        else:
            if radius_um > 5000:
                raise ValueError(f"fillet_radius_um must be <= 5000 um, got {radius_um}")
            self.fillet_radius_um = float(radius_um)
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
        return ref

    def union(self, obj: Any) -> ShapeRef:
        return self.add(obj)

    def subtract(self, obj: Any) -> None:
        """Subtract obstacles (e.g. micropillars, posts, barriers) from the fluid domain."""
        self._cuts.append(_as_geom(obj))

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

    def well(
        self,
        diameter: float,
        center: Anchor | tuple[float, float] = (0.0, 0.0),
        *,
        add: bool = True,
    ) -> ShapeRef:
        return self.circle(diameter=diameter, center=center, add=add)

    def pillar(
        self,
        diameter: float,
        center: Anchor | tuple[float, float] = (0.0, 0.0),
    ) -> ShapeRef:
        """Create a circular solid micropillar obstacle and immediately subtract it from the fluid domain."""
        ref = self.circle(diameter=diameter, center=center, add=False)
        self.subtract(ref)
        return ref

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
        return moved

    def place_left_of(self, ref: ShapeRef | Anchor, obj: ShapeRef, gap: float = 500.0) -> ShapeRef:
        anchor = ref.left if isinstance(ref, ShapeRef) else ref
        b = obj.bounds
        dx = (anchor.x - float(gap)) - b[2]
        dy = anchor.y - (b[1] + b[3]) / 2.0
        moved = obj.translate(dx, dy)
        self._solids.append(moved.geom)
        return moved

    # --- Channels & curves ---

    def channel(
        self,
        p1: Anchor | ShapeRef | tuple[float, float],
        p2: Anchor | ShapeRef | tuple[float, float],
        width: float,
        *,
        cap: str = "round",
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
        return ref

    def taper(
        self,
        p1: Anchor | ShapeRef | tuple[float, float],
        p2: Anchor | ShapeRef | tuple[float, float],
        width_start: float,
        width_end: float,
        *,
        cap: str = "round",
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
        return ref

    def polyline_channel(
        self,
        points: Sequence[Anchor | tuple[float, float]],
        width: float,
        *,
        rounded: bool = True,
        add: bool = True,
    ) -> ShapeRef:
        pts = [_as_xy(p) for p in points]
        if len(pts) < 2:
            raise ValueError("polyline_channel requires at least 2 points")
        line = LineString(pts)
        poly = line.buffer(
            float(width) / 2.0,
            cap_style=1 if rounded else 3,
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
        copies = [
            shp_translate(base, xoff=ix * pitch_x, yoff=iy * pitch_y)
            for ix in range(max(1, int(count_x)))
            for iy in range(max(1, int(count_y)))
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
        base = _as_geom(obj)
        if axis == "x":
            mirrored = shp_scale(base, xfact=1.0, yfact=-1.0, origin=(0.0, origin))
        elif axis == "y":
            mirrored = shp_scale(base, xfact=-1.0, yfact=1.0, origin=(origin, 0.0))
        else:
            raise ValueError("mirror axis must be 'x' or 'y'")
        ref = ShapeRef(geom=mirrored)
        if add:
            self._solids.append(mirrored)
        return ref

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

    def build_full(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
        shapes, ports = self.build_shapes_and_ports()
        return shapes, ports, list(self._annotations)

    def build_shapes_and_ports(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        populated_layers = [self._layers[name] for name in self._layer_order if self._layers[name]["solids"]]
        if not populated_layers:
            raise ValueError("Script produced an empty chip (no fluid geometry added)")

        is_multilayer = len(populated_layers) > 1 or populated_layers[0]["name"] != "main" or bool(self._vias)
        shapes: list[dict[str, Any]] = []
        all_bounds: list[tuple[float, float, float, float]] = []
        max_z_top = 0.0

        for lmeta in populated_layers:
            domain = unary_union(lmeta["solids"])
            if not domain.is_valid:
                domain = domain.buffer(0)

            # Apply optional global morphological fillet BEFORE subtracting micropillars/cuts,
            # otherwise buffer(+r).buffer(-r) would close and erase holes with radius <= r!
            if self.fillet_radius_um and self.fillet_radius_um > 0 and lmeta["kind"] == "fluid":
                r = self.fillet_radius_um
                try:
                    rounded = domain.buffer(r, quad_segs=10).buffer(-r, quad_segs=10)
                    if not rounded.is_empty and rounded.is_valid and rounded.area > domain.area * 0.5:
                        domain = rounded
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

            zb = round(float(lmeta["z_bottom"]), 4)
            zt = round(zb + float(lmeta["height"]), 4)
            max_z_top = max(max_z_top, zt)
            for poly in polys:
                all_bounds.append(poly.bounds)
                ext = _clean_ring(list(poly.exterior.coords), ccw=True)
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
        return shapes, list(self._ports)
