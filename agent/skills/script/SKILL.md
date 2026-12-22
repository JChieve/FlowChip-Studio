---
roles: [cad]
keywords: [tesla, 特斯拉, 曲线, 贝塞尔, 放射, 液滴捕获, trap, voronoi, 多孔, 复杂, 脚本, script, 自定义, 布尔, 器官, 水凝胶, 三通道, 微柱, dld, 分选, 梯度, 圣诞树, 螺旋, 流聚焦, ooc, porous, pillar, array]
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
- `chip.rect(width, height, center=(cx, cy), corner_radius=0.0, angle_deg=0.0, add=True) -> ShapeRef`
  - **NOTE**: `width` is along X (length), `height` is along Y (transverse span)!
- `chip.well(diameter, center=(cx, cy), add=True) -> ShapeRef`
- `chip.circle(diameter, center=(cx, cy), add=True) -> ShapeRef` (pass `add=False` when creating an obstacle to pass to `chip.subtract(...)`!)
- `chip.channel(p1, p2, width, add=True) -> ShapeRef` (`p1`/`p2` can be `(x, y)` tuples, `Anchor`, or `ShapeRef`)
- `chip.taper(p1, p2, w1, w2)` / `chip.bezier_channel(pts, width)` / `chip.arc_channel(center, radius, start_deg, end_deg, width)`
- `chip.subtract(obj)` — subtracts obstacles (pillars/posts/barriers) from the fluid domain. Always pass `add=False` when creating obstacle shapes!
- `chip.mark_inlet("inlet_1", target)` / `chip.mark_outlet("outlet_1", target)` — `target` is a `well` `ShapeRef` or `(x, y)` point on the boundary.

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

#### Strict Rules
1. The final fluid domain MUST be a **single connected polygon** (no floating islands) after `subtract()`.
2. Every external inlet/outlet well MUST overlap/connect to the main fluid domain via `chip.channel(...)` and be registered with `chip.mark_inlet(...)` / `chip.mark_outlet(...)`.
3. Never create obstacle circles with default `add=True` before `subtract()` — always pass `add=False`!
4. Keep distinct circular port wells separated by at least 100 μm edge-to-edge clearance (`center_distance >= r1 + r2 + 100`) so inlet/outlet punch holes never merge.
5. ALWAYS fill `key_params` with 3–8 concise, domain-specific Chinese parameter name → value pairs tailored to this chip (e.g., `{"主分选腔室": "3000 × 800 μm", "微柱直径": "40 μm", "微柱中心距": "80 μm", "周期偏移": "N = 10", "入口/出口通道宽": "200 / 250 μm"}`) so the UI displays clean, chip-specific parameters instead of generic placeholders.
