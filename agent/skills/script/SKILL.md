---
roles: [cad]
keywords: [um, chip, 芯片, 通道, 设计, tesla, 特斯拉, 曲线, 贝塞尔, 放射, 液滴捕获, trap, voronoi, 多孔, 复杂, 脚本, script, 自定义, 布尔, 器官, 水凝胶, 三通道, 微柱, dld, 分选, 梯度, 圣诞树, 螺旋, 流聚焦, ooc, porous, pillar, array, 堆叠, 多层, 双层, 多孔膜, 过孔, 肺芯片, 肠芯片, 血脑屏障, stack, multilayer, membrane, via]
---

### Code-as-CAD Skill (`propose_cad_script` + `MicrofluidicsKernel`)

For a central inlet, symmetric binary trees and an annular collector with a single outlet,
call the preloaded function inside build, using the requested dimensions in µm:
`radial_bifurcation_tree(chip, size=40000, directions=4, levels=4, root_width=800, inlet_diameter=2000, collector_width=800, wall=100, exponent=3)`.
It builds all channels and both ports. Do not duplicate them. Here size is square footprint,
levels counts splits per sector, and widths scale by 2**(-1/exponent) per split.
Use only for matching topology. The cubic law is a width heuristic for fixed-height rectangular channels.

For complex, multi-chamber, closely-spaced, or boolean microfluidic geometries (3-lane organ-on-a-chip, DLD micropillar arrays, porous media, Tesla valves, spirals, curves, droplet traps), call `propose_cad_script` with `script_code` defining `def build(chip: ChipBuilder):`.

#### Exact `ChipBuilder` API Signatures (all units in μm)
Pre-imported in sandbox: `ChipBuilder`, `Anchor`, `ShapeRef`, `math`, `np`, `serpentine`, `bifurcation_tree`, `gradient_tree`, `pillar_array`, `spiral`, `tesla_valve`.
- `chip.set_height(height_um)` and optional `chip.set_fillet(radius_um)`
- `chip.param(key, default, label="中文名", unit="μm", min=..., max=...) -> float` — **declare user-editable parametric variables** (e.g. `d_in = chip.param("inlet_diameter", 1000, label="入口孔径")`, `w_lead = chip.param("lead_width", 400, label="入口主流道宽")`, `l_lead = chip.param("lead_length", 600, label="入口引出段长")`). Values are exposed in the right-hand Parameter Panel so users can adjust dimensions and rebuild instantly with zero LLM calls!
- `chip.dim(p1, p2, label="窄缝 10×30 μm", offset=0.0)` / `chip.dim_angle(vertex, p1, p2, label="楔角 60°", radius=25.0)` — attach 2D/DXF engineering linear & angle dimension callouts for critical features (micro-scale dims fold automatically at 100% overview and reveal on zoom).
- `chip.rect(width, height, center=(cx, cy), corner_radius=0.0, angle_deg=0.0, add=True) -> ShapeRef`
  - **NOTE**: `width` is along X (length), `height` is along Y (transverse span)!
- `chip.well(diameter, center=(cx, cy), add=True) -> ShapeRef`
- `chip.circle(diameter, center=(cx, cy), add=True) -> ShapeRef` (pass `add=False` when creating an obstacle to pass to `chip.subtract(...)`!)
- `chip.pillar(diameter, center=(cx, cy)) -> ShapeRef` — creates a circular solid micropillar and **automatically subtracts it** from the fluid domain!
- `chip.support_pillars(diameter=20, pitch=100, min_channel_width=200) -> ShapeRef` — **one-line PDMS anti-collapse support pillar generator**: call AFTER adding channels/trees/wells to automatically place a symmetric pillar grid ONLY inside wide channels (`width >= min_channel_width`), automatically keeping wall clearance and excluding port wells and narrow channels! Never manually compute coordinates for tree-branch support pillars.
- `chip.polygon(points, add=True) -> ShapeRef` — arbitrary closed polygon (triangles, 60° wedges, trapezoids, hexagons); pass `add=False` when creating a polygon obstacle to pass to `chip.subtract(...)`!
- `chip.channel(p1, p2, width, cap="flat", add=True) -> ShapeRef` (`p1`/`p2` can be `(x, y)` tuples, `Anchor`, or `ShapeRef`; `cap="flat"` prevents protruding round ears at bifurcations—route channels to well centers `(cx, cy)` or extend endpoints slightly into adjacent channels for clean unions)
- `chip.polyline_channel(points, width, rounded=True, add=True) -> ShapeRef` — **universal primitive for ANY multi-segment path or smooth mathematical curve** (sine waves, spirals, S-bends, custom contours: sample `points` with `math`/`np` and pass `rounded=True`; for crisp 90° mitered bends with zero notch, pass `rounded=False`)
- `chip.taper(p1, p2, width_start, width_end, cap="flat")` / `chip.bezier_channel(p0, p1, p2, p3, width)` / `chip.arc_channel(center, radius, start_deg, end_deg, width)`
- `chip.subtract(obj)` — subtracts obstacles (pillars/posts/barriers) from the fluid domain. Always pass `add=False` when creating obstacle shapes!
- **CAD Transform Primitives (Mirror / Array / Offset / Rotate)**:
  - `chip.mirror(obj, axis="y"|"x", origin=0.0, add=True) -> ShapeRef` — mirrors a shape AND its `.inlets`/`.outlets` anchors (`axis="y"` = left-right across `x=origin`; `axis="x"` = top-bottom across `y=origin`).
  - `chip.mirror_layer(axis="y"|"x", origin=0.0)` — mirrors the **ENTIRE active layer** (all fluid solids + subtracted cuts + well masks) in one line for guaranteed 100% left-right or top-bottom symmetry!
  - `chip.array_2d(obj, count_x, count_y, pitch_x, pitch_y, add=True) -> ShapeRef` / `chip.polar_array(obj, count, center=(cx, cy), add=True) -> ShapeRef` (pass `add=False` then `chip.subtract(...)` for obstacle arrays).
  - `chip.offset_shape(obj, distance, join="round"|"miter"|"bevel", add=False) -> ShapeRef` (positive = expand, negative = shrink) / `chip.rotate_shape(obj, angle_deg, origin=(cx, cy), add=True) -> ShapeRef` (preserves rotated anchors) / `shape.translate(dx, dy)` / `anchor.offset(dx, dy)`.
- `chip.mark_inlet("inlet_1", target)` / `chip.mark_outlet("outlet_1", target)` — `target` is a `well` `ShapeRef` or `(x, y)` point on the boundary.
- `chip.attach_port(name, target, width=400, length=600, diameter=1000, direction="left"|"right"|"up"|"down"|"auto") -> ShapeRef` — **recommended one-line kernel syscall** that draws a watertight lead channel of exact net straight `length` outside the well rim, adds the circular well, and calls `mark_inlet`/`mark_outlet` automatically (guarantees exact symmetric inlet/outlet lead lengths with zero manual coordinate math!).
- `chip.manifold_collector(anchors, width=400, branch_width=50, offset=0, direction="right"|"left"|"up"|"down") -> ShapeRef` — **one-line kernel syscall** that merges N parallel branch endpoints cleanly into a single constant-width collector bus bar with zero corner notches and exposes `.outlets[0]` at the outer midpoint (ready for `chip.attach_port("outlet", bus.outlets[0], ...)`).

#### Multi-Layer Stackable Organ-on-a-Chip API (2.5D / 3D Z-Stacking)
When the user requests a **stacked / multi-layer chip** (e.g., dual-layer lung/gut/BBB Organ-on-a-Chip, porous membrane sandwich, or 3D via-interconnected layers):
- `with chip.layer(name, z_bottom=0, height=100, kind="fluid"):` — defines a Z-layer (`kind="fluid"` for channels/chambers, `kind="membrane"` for porous PDMS/PET membrane). Channels on different layers can cross in XY without merging!
- `chip.via(diameter=200, center=(x, y), from_layer="bottom", to_layer="top")` — creates a vertical interconnecting via hole bridging two layers (MUST sit inside the XY overlap of both layers).
- `chip.alignment_marks()` — auto-places 4 lithography/bonding alignment crosses around the chip corners.
- Example (Dual-Layer Crossed Organ-on-a-Chip with Porous Membrane):
```python
def build(chip: ChipBuilder):
    chip.set_height(100)
    with chip.layer("vascular", z_bottom=0, height=100, kind="fluid"):
        chip.rect(width=2400, height=400, center=(0, 0), corner_radius=60)
        w1 = chip.well(diameter=500, center=(-1700, 0))
        w2 = chip.well(diameter=500, center=(1700, 0))
        chip.channel((-1700, 0), (-1180, 0), width=200)
        chip.channel((1180, 0), (1700, 0), width=200)
        chip.mark_inlet("inlet_vascular", w1)
        chip.mark_outlet("outlet_vascular", w2)
    with chip.layer("membrane", z_bottom=100, height=20, kind="membrane"):
        chip.rect(width=1200, height=1200, center=(0, 0), corner_radius=80)
    with chip.layer("tissue", z_bottom=120, height=150, kind="fluid"):
        chip.rect(width=400, height=2400, center=(0, 0), corner_radius=60)
        w3 = chip.well(diameter=500, center=(0, 1700))
        w4 = chip.well(diameter=500, center=(0, -1700))
        chip.channel((0, 1700), (0, 1180), width=200)
        chip.channel((0, -1180), (0, -1700), width=200)
        chip.mark_inlet("inlet_tissue", w3)
        chip.mark_outlet("outlet_tissue", w4)
    chip.alignment_marks()
```

#### Built-in Parametric Components
- `tv = chip.add(tesla_valve(stages=4, channel_width=120, stage_length=900, loop_offset=340, bypass_width=100, start=(0, 0)))` — true alternating smooth Bezier teardrop Tesla valve; connect wells to `tv.inlets[0]` and `tv.outlets[0]`!
- `sp = chip.add(serpentine(width=100, amplitude=400, pitch=400, cycles=4, start=(0, 0)))` — connect to `sp.inlets[0]` / `sp.outlets[0]`
- `bt = chip.add(bifurcation_tree(levels=6, widths=[400, 283, 200, 141, 100, 71, 50], branch_length=300, leaf_pitch=100, start=(0, 0), direction="split"))` — **zero-notch orthogonal Murray-law binary tree** (`direction="split"` for 1→2^m with `bt.inlets[0]` & `bt.outlets`; `direction="merge"` for 2^m→1 collector with `bt.inlets` at `start.x` & `bt.outlets[0]`). Always read exact leaf coordinates `xl = bt.outlets[0].x` and `a.y` for downstream branches/collectors — NEVER guess X coordinates manually!
- `gt = chip.add(gradient_tree(inlets=2, stages=4, channel_width=80, stage_dx=1200, branch_pitch=600, start=(0, 0)))` — `gt.inlets`, `gt.outlets` (`inlets + stages` anchors)
- `sr = chip.add(spiral(turns=3.0, channel_width=180, inner_radius=800, spacing=360, center=(0, 0)))` — `sr.inlets[0]`, `sr.outlets[0]`
- `chip.subtract(pillar_array(bounds=(xmin, ymin, xmax, ymax), diameter=60, pitch_x=160, pitch_y=160, stagger_x=80))` — **MUST use `chip.subtract(...)`, NEVER `chip.add(...)`** (pillars are solid obstacles cut out of the fluid chamber)!

#### Verified Pattern Example (3-Lane Organ-on-a-Chip with Pillar Barriers)
```python
def build(chip: ChipBuilder):
    chip.set_height(100)
    # Single unified fluid domain covering central gel chamber (600 um) + two side lanes (300 um each)
    chip.rect(width=3000, height=1200, center=(0, 0))
    # Subtract two rows of circular micropillars (diameter 60 um, pitch 100 um) at y = +/-300 um
    for y_row in (-300, 300):
        for i in range(-13, 14):
            chip.subtract(chip.circle(diameter=60, center=(i * 100, y_row), add=False))
    # Independent inlets & outlets for top (+450), middle (0), bottom (-450) lanes
    for idx, y_lane in enumerate((450, 0, -450), start=1):
        w_in = chip.well(diameter=500, center=(-2200, y_lane))
        w_out = chip.well(diameter=500, center=(2200, y_lane))
        chip.channel((-2200, y_lane), (-1500, y_lane), width=300 if y_lane else 400)
        chip.channel((1500, y_lane), (2200, y_lane), width=300 if y_lane else 400)
        chip.mark_inlet(f"inlet_{idx}", w_in)
        chip.mark_outlet(f"outlet_{idx}", w_out)
```

#### Universal First-Principles Modeling Rules (applies to ANY chip)
1. **Smooth curves, never crude polylines**: Whenever a design calls for curved, sine-wave, teardrop, arc, spiral, or streamlined walls/loops, ALWAYS sample smooth points with `math`/`np` and call `chip.polyline_channel(pts, width, rounded=True)` (or `chip.bezier_channel` / `chip.arc_channel`) — NEVER substitute a rectangular/square-wave helper like `serpentine()` when a smooth sine/organic curve is requested, and NEVER approximate smooth curves with 2–3 jagged straight-line triangles or boxy rectangles. For multi-segment paths (whether smooth or 90° square), prefer a single `chip.polyline_channel(pts, width, rounded=True/False)` over disjoint `channel()` segments so every bend is cleanly mitered/rounded with zero notches.
2. **Physics-aware clearance & anti-bypass**: When placing obstacle/pillar arrays inside a chamber, match the wall-to-pillar edge gap with the internal pillar gap so fluid does not short-circuit along the top/bottom walls.
3. **Single connected fluid domain**: The final domain MUST be one connected polygon (no floating islands or dangling dead-end branches) after `subtract()`.
4. **Clean port geometry**: Every external inlet/outlet well MUST connect to the main fluid domain via `chip.channel(...)`, be registered with `chip.mark_inlet(...)` / `chip.mark_outlet(...)`, and keep at least 100 μm edge-to-edge clearance between distinct port wells (`center_distance >= r1 + r2 + 100`).
5. **Obstacles require `add=False`**: Always pass `add=False` when creating shapes to pass to `chip.subtract(...)`.
6. **Parametric controls (`chip.param`)**: Declare key tunable dimensions with `chip.param(key, default, label="中文名", min=..., max=...)` inside `def build(chip)` so the UI exposes live 0-token parameter sliders/inputs; do NOT duplicate those values in `key_params` (leave `key_params` empty when `chip.param` is used).
