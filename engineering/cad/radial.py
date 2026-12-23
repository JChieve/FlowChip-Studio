"""Symmetric binary tree sectors feeding one annular collector. Dimensions in µm."""
import math
from shapely.geometry import LineString, Point


def radial_bifurcation_tree(chip, size=40000, directions=4, levels=4, root_width=800,
                            inlet_diameter=2000, collector_width=800, wall=100, exponent=3):
    """Build a complete network. Only junctions with a shared endpoint may intersect."""
    if not (type(directions) is int and 2 <= directions <= 12 and
            type(levels) is int and 1 <= levels <= 7 and directions * 2**levels <= 128):
        raise ValueError("Use 2–12 sectors, 1–7 levels and at most 128 leaves")
    if not all(0 < x <= 1e6 for x in (size, root_width, inlet_diameter, collector_width, wall)) or not 1 <= exponent <= 6:
        raise ValueError("Invalid radial network dimensions or exponent")
    outer = size / 2 - wall
    radius = outer - 2 * collector_width - wall
    widths = [root_width * 2 ** (-i / exponent) for i in range(levels + 1)]
    start = inlet_diameter / 2 + wall + root_width
    if radius <= start + levels * wall or inlet_diameter <= root_width:
        raise ValueError("Insufficient space for the inlet, branching levels and ring")

    def polar(r, a):
        return (r * math.cos(a), r * math.sin(a))

    def layout(fraction):
        # Move the first branch outwards if neighboring sectors crowd the inlet.
        r0 = start + fraction * (radius - start)
        segments = []
        sector = math.tau / directions
        for i in range(directions):
            root = polar(r0, sector * i)
            segments.append(((0, 0), root, root_width))
            nodes = [(root, sector * i)]
            for depth in range(1, levels + 1):
                r = r0 + (radius - r0) * depth / levels
                children = []
                for p, angle in nodes:
                    for sign in (-1, 1):
                        a = angle + sign * sector / 2 ** (depth + 1)
                        q = polar(r, a)
                        segments.append((p, q, widths[depth]))
                        children.append((q, a))
                nodes = children
        return segments

    def clear(segments):
        lines = []
        for p, q, w in segments:
            line = LineString([p, q])
            if p != (0, 0) and line.distance(Point(0, 0)) < inlet_diameter / 2 + wall + w / 2:
                return False
            if math.hypot(*q) < radius - 1e-6 and math.hypot(*q) + w / 2 + wall > radius - collector_width / 2:
                return False
            for a, b, width, other in lines:
                if p not in (a, b) and q not in (a, b) and line.distance(other) < (width + w) / 2 + wall:
                    return False
            lines.append((p, q, w, line))
        return True

    for fraction in (0.12, 0.22, 0.32, 0.42, 0.02):
        branches = layout(fraction)
        if clear(branches):
            break
    else:
        raise ValueError("Branch clearance failed. Increase size or reduce levels/widths; keep required wall.")
    chip.mark_inlet("inlet_1", chip.well(inlet_diameter))
    for p, q, width in branches:
        chip.channel(p, q, width)
    chip.arc_channel((0, 0), radius, 0, 360, collector_width, steps=512)
    chip.channel((radius, 0), (outer - collector_width / 2, 0), collector_width)
    chip.mark_outlet("outlet_1", chip.well(collector_width, center=(outer - collector_width / 2, 0)))
    return widths
