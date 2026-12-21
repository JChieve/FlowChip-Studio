"""Dynamic Microfluidic Pattern Registry for FlowChip Studio v2.0.

Instead of stuffing all chip rules into one giant System Prompt on every LLM call,
this registry dynamically injects ONLY the concise domain rules & examples matching
the user's detected `pattern_tags` and `preferred_mode`.
"""
from __future__ import annotations

from typing import Iterable

_PATTERN_SNIPPETS: dict[str, str] = {
    "gradient_tree": (
        "[Pattern: gradient_tree]\n"
        "- Outlets count = `inlets + stages` (e.g. 2 inlets + 3 stages = 5 outlets, NOT 2^3).\n"
        "- Connect EVERY `{id}_in_i` to upstream inlet wells and EVERY `{id}_out_i` to downstream chambers/collectors.\n"
        "- When feeding multiple parallel outputs into a downstream `chamber`, create per-branch horizontal entry nodes "
        "(`anchor_to='{tree}_out_i'`, `dy=0`) at the chamber's left edge rather than wiring all branches to the chamber center."
    ),
    "bifurcation_tree": (
        "[Pattern: bifurcation_tree]\n"
        "- Use `kind='bifurcation_tree'` instead of manually wiring 1-to-2/4/8/16 splitters.\n"
        "- Connect downstream elements to `{id}_leaf_i` horizontally; avoid serpentine waves if `leaf_pitch <= 2*amplitude + width + 100`."
    ),
    "pillar_dld": (
        "[Pattern: pillar_dld / porous]\n"
        "- Place `kind='pillar_array'` strictly inside a `chamber` (use `col_shift_y` for DLD arrays, `stagger_x` for staggered porous media).\n"
        "- Ensure pillar diameter < min(pitch_x, pitch_y) - 20 um so fluid paths stay open."
    ),
    "spiral": (
        "[Pattern: spiral]\n"
        "- Use `kind='spiral'` and connect external ports to `{id}_in` and `{id}_out` with explicit `channel` links."
    ),
    "droplet": (
        "[Pattern: droplet / T_junction]\n"
        "- For classic T/Y droplet generators, use `chip_type='T_junction'` or `'Y_junction'` with canonical `inlet_1`, `inlet_2`, `outlet`.\n"
        "- For flow-focusing or droplet trap arrays, prefer `blocks` or `propose_cad_script`."
    ),
    "complex_script": (
        "[Pattern: Code-as-CAD (`propose_cad_script`)]\n"
        "Write clean Python defining `def build(chip: ChipBuilder):` using pre-imported `ChipBuilder`, `math`, `np`, "
        "`serpentine`, `bifurcation_tree`, `gradient_tree`, `pillar_array`, `spiral`, `tesla_valve`.\n"
        "Rules:\n"
        "1. Call `chip.set_height(h)` and optional `chip.set_fillet(r)`.\n"
        "2. Compose primitives (`chip.rect`, `chip.well`, `chip.channel`, `chip.bezier_channel`, `chip.arc_channel`, `chip.taper`, `chip.subtract`, `chip.array_2d`, `chip.polar_array`, `chip.mirror`).\n"
        "3. Use `chip.connect(...)` or `chip.connect_many_to_edge(...)` for clean routing.\n"
        "4. ALWAYS call `chip.mark_inlet('inlet_1', ...)` and `chip.mark_outlet('outlet_1', ...)` on external ports so COMSOL binds boundaries accurately.\n"
        "Example:\n"
        "```python\n"
        "def build(chip):\n"
        "    chip.set_height(100)\n"
        "    valve = chip.add(tesla_valve(stages=4, channel_width=120))\n"
        "    w_in = chip.well(1000, center=(valve.inlets[0].x - 800, valve.inlets[0].y))\n"
        "    w_out = chip.well(1000, center=(valve.outlets[0].x + 800, valve.outlets[0].y))\n"
        "    chip.connect(w_in.right, valve.inlets[0], width=120)\n"
        "    chip.connect(valve.outlets[0], w_out.left, width=120)\n"
        "    chip.mark_inlet('inlet_1', w_in)\n"
        "    chip.mark_outlet('outlet_1', w_out)\n"
        "```"
    ),
}


def build_pattern_context(pattern_tags: Iterable[str] | None, preferred_mode: str = "blocks") -> str:
    tags = [str(t).strip().lower() for t in (pattern_tags or []) if str(t).strip()]
    selected: list[str] = []
    seen: set[str] = set()

    def _add(key: str) -> None:
        if key in _PATTERN_SNIPPETS and key not in seen:
            seen.add(key)
            selected.append(_PATTERN_SNIPPETS[key])

    for tag in tags:
        if "gradient" in tag or "christmas" in tag:
            _add("gradient_tree")
        elif "bifurcation" in tag or "tree" in tag:
            _add("bifurcation_tree")
        elif "pillar" in tag or "dld" in tag or "porous" in tag or "ooc" in tag:
            _add("pillar_dld")
        elif "spiral" in tag:
            _add("spiral")
        elif "droplet" in tag or "t_junction" in tag or "focus" in tag:
            _add("droplet")
        elif "script" in tag or "tesla" in tag or "complex" in tag or "voronoi" in tag or "radial" in tag:
            _add("complex_script")

    if preferred_mode == "script":
        _add("complex_script")

    return "\n\n".join(selected)
