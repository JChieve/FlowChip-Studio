---
roles: [cad]
keywords: [tesla, 特斯拉, 曲线, 贝塞尔, 放射, 液滴捕获, trap, voronoi, 多孔, 复杂, 脚本, script, 自定义, 布尔]
---

### Code-as-CAD Skill (`propose_cad_script` + `MicrofluidicsKernel`)

When the requested microfluidic chip requires curves, polar arrays, Tesla valves, droplet traps, Voronoi/custom shapes, or complex boolean operations that are cleaner in Python than in JSON `blocks`, call `propose_cad_script` defining `def build(chip: ChipBuilder):`.

Pre-imported symbols inside the sandbox:
- `ChipBuilder`, `Anchor`, `ShapeRef`, `math`, `np`
- Components: `serpentine`, `bifurcation_tree`, `gradient_tree`, `pillar_array`, `spiral`, `tesla_valve`

Rules:
1. Call `chip.set_height(height_um)` and optional `chip.set_fillet(radius_um)`.
2. Compose with `chip.rect`, `chip.well`, `chip.channel`, `chip.taper`, `chip.bezier_channel`, `chip.arc_channel`, `chip.subtract`, `chip.array_2d`, `chip.polar_array`, `chip.mirror`.
3. Use `chip.connect(a1, a2, width)` or `chip.connect_many_to_edge(anchors, chamber.left_edge, width)` so branches enter chambers cleanly.
4. ALWAYS mark external ports via `chip.mark_inlet("inlet_1", ...)` and `chip.mark_outlet("outlet_1", ...)` so COMSOL binds boundaries accurately.
5. All geometry is immediately verified by the deterministic `GeometryLinter` (single connected domain, no self-intersection, no floating ports).
