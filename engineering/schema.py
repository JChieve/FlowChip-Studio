import math
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ID = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Length = Annotated[float, Field(ge=1, le=200_000, allow_inf_nan=False)]
Coord = Annotated[float, Field(ge=-200_000, le=200_000, allow_inf_nan=False)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Segment(Strict):
    kind: Literal["straight", "taper", "serpentine", "side_inlet", "arc"]
    length: Length | None = None
    width: Length | None = None
    width_start: Length | None = None
    width_end: Length | None = None
    cycles: int | None = Field(default=None, ge=1, le=30)
    amplitude: Length | None = None
    pitch: Length | None = None
    corner_style: Literal["square", "rounded"] | None = None
    side: Literal["top", "bottom", "both"] | None = None
    branch_length: Length | None = None
    branch_angle_deg: float | None = Field(default=None, ge=30, le=150, allow_inf_nan=False)
    port_diameter: Length | None = None
    top_port_diameter: Length | None = None
    bottom_port_diameter: Length | None = None
    angle_deg: float | None = Field(default=None, ge=-270, le=270, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_segment(self):
        if self.kind != "serpentine" and self.corner_style is not None:
            raise ValueError("corner_style is only supported for serpentine segments")
        if self.kind != "arc" and self.angle_deg is not None:
            raise ValueError("angle_deg is only supported for arc segments")
        if self.kind != "side_inlet" and any(
            v is not None
            for v in (
                self.branch_angle_deg,
                self.port_diameter,
                self.top_port_diameter,
                self.bottom_port_diameter,
            )
        ):
            raise ValueError(
                "branch_angle_deg and port_diameter fields are only supported for side_inlet segments"
            )

        if self.kind == "straight":
            if self.length is None or self.width is None:
                raise ValueError("straight segment requires length and width")
        elif self.kind == "taper":
            if self.length is None or self.width_start is None or self.width_end is None:
                raise ValueError("taper segment requires length, width_start, and width_end")
        elif self.kind == "serpentine":
            if None in (self.cycles, self.amplitude, self.pitch, self.width):
                raise ValueError("serpentine segment requires cycles, amplitude, pitch, and width")
            if self.pitch < 2.5 * self.width or self.amplitude < 1.5 * self.width:
                raise ValueError("serpentine pitch must be >= 2.5*width and amplitude >= 1.5*width")
            if self.corner_style is None:
                self.corner_style = "square"
        elif self.kind == "side_inlet":
            if None in (self.side, self.width, self.branch_length):
                raise ValueError("side_inlet segment requires side, width, and branch_length")
            if self.side == "top" and self.bottom_port_diameter is not None:
                raise ValueError("bottom_port_diameter is not allowed when side='top'")
            if self.side == "bottom" and self.top_port_diameter is not None:
                raise ValueError("top_port_diameter is not allowed when side='bottom'")
            for d_name, d_val in (
                ("port_diameter", self.port_diameter),
                ("top_port_diameter", self.top_port_diameter),
                ("bottom_port_diameter", self.bottom_port_diameter),
            ):
                if d_val is not None and d_val < self.width:
                    raise ValueError(f"side_inlet {d_name} ({d_val} um) must be >= branch width ({self.width} um)")
        elif self.kind == "arc":
            if None in (self.length, self.width, self.angle_deg):
                raise ValueError("arc segment requires length, width, and angle_deg")
            if abs(self.angle_deg) < 1.0:
                raise ValueError("arc angle_deg magnitude must be >= 1 degree; use straight for 0 degree")
            radius = 180.0 * self.length / (math.pi * abs(self.angle_deg))
            min_radius = 0.6 * self.width
            if radius < min_radius:
                min_len = min_radius * math.pi * abs(self.angle_deg) / 180.0
                raise ValueError(
                    f"arc radius ({radius:.2f} um) is too tight for width {self.width} um; "
                    f"length must be >= {min_len:.2f} um"
                )
        return self


class Waypoint(Strict):
    x: Coord
    y: Coord


class BlockWell(Strict):
    kind: Literal["well"]
    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    diameter: Length
    is_port: bool = False
    depth_um: Length | None = None


class BlockChamber(Strict):
    kind: Literal["chamber"]
    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    width: Length
    length: Length
    corner_radius: float = Field(default=0.0, ge=0.0, le=50_000, allow_inf_nan=False)
    angle_deg: float = Field(default=0.0, ge=-180.0, le=180.0, allow_inf_nan=False)
    depth_um: Length | None = None

    @model_validator(mode="after")
    def validate_chamber(self):
        max_r = 0.5 * min(self.width, self.length)
        if self.corner_radius > max_r + 1e-6:
            raise ValueError(
                f"chamber corner_radius ({self.corner_radius} um) must be <= half of min dimension ({max_r:.2f} um)"
            )
        return self


class BlockNode(Strict):
    """汇流接点 / 通道开放端头锚点（用于分支 T 型接点或外伸接管端口）。"""
    kind: Literal["node"]
    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    is_port: bool = False
    port_diameter: Length | None = None

    @model_validator(mode="after")
    def validate_node(self):
        if self.port_diameter is not None:
            self.is_port = True
        return self


class BlockChannel(Strict):
    kind: Literal["channel"]
    from_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    to_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    width: Length
    style: Literal["straight", "taper", "serpentine"] = "straight"
    width_start: Length | None = None
    width_end: Length | None = None
    cycles: int | None = Field(default=None, ge=1, le=30)
    amplitude: Length | None = None
    pitch: Length | None = None
    corner_style: Literal["square", "rounded"] | None = None
    waypoints: list[Waypoint] | None = Field(default=None, min_length=1, max_length=20)

    @model_validator(mode="after")
    def validate_channel(self):
        if self.from_id == self.to_id:
            raise ValueError("channel from_id and to_id must be different nodes")
        if self.style == "straight":
            if any(v is not None for v in (self.width_start, self.width_end, self.cycles, self.amplitude, self.pitch, self.corner_style)):
                raise ValueError("straight channel does not accept taper or serpentine fields")
        elif self.style == "taper":
            if self.width_start is None or self.width_end is None:
                raise ValueError("taper channel requires width_start and width_end")
            if any(v is not None for v in (self.cycles, self.amplitude, self.pitch, self.corner_style)):
                raise ValueError("taper channel does not accept serpentine fields")
        elif self.style == "serpentine":
            if None in (self.cycles, self.amplitude, self.pitch):
                raise ValueError("serpentine channel requires cycles, amplitude, and pitch")
            if self.pitch < 2.5 * self.width or self.amplitude < 1.5 * self.width:
                raise ValueError("serpentine pitch must be >= 2.5*width and amplitude >= 1.5*width")
            if self.corner_style is None:
                self.corner_style = "square"
            if self.width_start is not None or self.width_end is not None:
                raise ValueError("serpentine channel does not accept taper width_start/width_end")
        return self


class ArrayNodeTemplate(Strict):
    kind: Literal["well", "chamber"]
    diameter: Length | None = None
    width: Length | None = None
    length: Length | None = None
    corner_radius: float = Field(default=0.0, ge=0.0, le=50_000, allow_inf_nan=False)
    angle_deg: float = Field(default=0.0, ge=-180.0, le=180.0, allow_inf_nan=False)
    is_port: bool = False
    depth_um: Length | None = None

    @model_validator(mode="after")
    def validate_template(self):
        if self.kind == "well":
            if self.diameter is None:
                raise ValueError("well array template requires diameter")
            if any(v is not None for v in (self.width, self.length)) or abs(self.angle_deg) > 1e-9:
                raise ValueError("well array template does not accept chamber width/length/angle_deg")
        elif self.kind == "chamber":
            if self.width is None or self.length is None:
                raise ValueError("chamber array template requires width and length")
            if self.diameter is not None or self.is_port:
                raise ValueError("chamber array template does not accept well diameter or is_port")
            max_r = 0.5 * min(self.width, self.length)
            if self.corner_radius > max_r + 1e-6:
                raise ValueError(
                    f"chamber template corner_radius ({self.corner_radius} um) must be <= half of min dimension ({max_r:.2f} um)"
                )
        return self


class BlockLinearArray(Strict):
    kind: Literal["linear_array"]
    prefix: str = Field(min_length=1, max_length=32, pattern=r"^[A-Za-z][A-Za-z0-9_]*$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    template: ArrayNodeTemplate
    count_x: int = Field(default=1, ge=1, le=50)
    count_y: int = Field(default=1, ge=1, le=50)
    pitch_x: Length = 1000.0
    pitch_y: Length = 1000.0
    connect_x_width: Length | None = None
    connect_y_width: Length | None = None

    @model_validator(mode="after")
    def validate_array(self):
        if self.count_x == 1 and self.count_y == 1:
            raise ValueError("linear_array requires count_x > 1 or count_y > 1; use well/chamber for a single element")
        t = self.template
        if self.count_x > 1:
            span_x = t.diameter if t.kind == "well" else t.length
            if self.pitch_x <= span_x:
                raise ValueError(
                    f"pitch_x ({self.pitch_x} um) must be > element span ({span_x} um) to avoid zero wall thickness"
                )
            if self.connect_x_width is not None and self.connect_x_width > span_x:
                raise ValueError(f"connect_x_width ({self.connect_x_width} um) must be <= element span ({span_x} um)")
        if self.count_y > 1:
            span_y = t.diameter if t.kind == "well" else t.width
            if self.pitch_y <= span_y:
                raise ValueError(
                    f"pitch_y ({self.pitch_y} um) must be > element span ({span_y} um) to avoid zero wall thickness"
                )
            if self.connect_y_width is not None and self.connect_y_width > span_y:
                raise ValueError(f"connect_y_width ({self.connect_y_width} um) must be <= element span ({span_y} um)")
        return self


class BlockPillarArray(Strict):
    """流道内部镂空微柱/障碍物阵列（从流道流体域中做布尔差集，用于三通道器官芯片、DLD、多孔介质等）。"""
    kind: Literal["pillar_array"]
    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    shape: Literal["circle", "rect"] = "circle"
    diameter: Length | None = None
    pillar_width: Length | None = None
    pillar_length: Length | None = None
    count_x: int = Field(default=1, ge=1, le=60)
    count_y: int = Field(default=1, ge=1, le=60)
    pitch_x: Length = 100.0
    pitch_y: Length = 100.0
    stagger_x: float = Field(default=0.0, ge=-50_000, le=50_000, allow_inf_nan=False)
    col_shift_y: float = Field(default=0.0, ge=-50_000, le=50_000, allow_inf_nan=False)
    angle_deg: float = Field(default=0.0, ge=-180.0, le=180.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def validate_pillars(self):
        if self.count_x * self.count_y > 600:
            raise ValueError(
                f"pillar_array total count ({self.count_x * self.count_y}) exceeds limit 600; "
                "reduce count_x or count_y"
            )
        if self.shape == "circle":
            if self.diameter is None:
                raise ValueError("circle pillar_array requires diameter")
            if self.pillar_width is not None or self.pillar_length is not None:
                raise ValueError("circle pillar_array does not accept pillar_width/pillar_length")
            if self.count_x > 1 and self.pitch_x <= self.diameter:
                raise ValueError(
                    f"pillar_array pitch_x ({self.pitch_x} um) must be > diameter ({self.diameter} um)"
                )
            if self.count_y > 1 and self.pitch_y <= self.diameter:
                raise ValueError(
                    f"pillar_array pitch_y ({self.pitch_y} um) must be > diameter ({self.diameter} um)"
                )
        else:
            if self.pillar_width is None or self.pillar_length is None:
                raise ValueError("rect pillar_array requires pillar_width and pillar_length")
            if self.diameter is not None:
                raise ValueError("rect pillar_array does not accept diameter")
            if self.count_x > 1 and self.pitch_x <= self.pillar_length:
                raise ValueError(
                    f"pillar_array pitch_x ({self.pitch_x} um) must be > pillar_length ({self.pillar_length} um)"
                )
            if self.count_y > 1 and self.pitch_y <= self.pillar_width:
                raise ValueError(
                    f"pillar_array pitch_y ({self.pitch_y} um) must be > pillar_width ({self.pillar_width} um)"
                )
        return self


class BlockSpiral(Strict):
    """阿基米德螺旋通道原语（自动暴露 `{id}_in` 与 `{id}_out` 锚点供通道连接）。"""
    kind: Literal["spiral"]
    id: str = Field(min_length=1, max_length=32, pattern=r"^[A-Za-z][A-Za-z0-9_]*$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    width: Length
    inner_radius: Length
    pitch: Length
    turns: float = Field(ge=0.5, le=12.0, allow_inf_nan=False)
    start_angle_deg: float = Field(default=0.0, ge=-360.0, le=360.0, allow_inf_nan=False)
    direction: Literal["ccw", "cw"] = "ccw"

    @model_validator(mode="after")
    def validate_spiral(self):
        min_r = 0.8 * self.width
        if self.inner_radius < min_r:
            raise ValueError(
                f"spiral inner_radius ({self.inner_radius} um) must be >= 0.8*width ({min_r:.1f} um)"
            )
        min_pitch = 1.5 * self.width
        if self.pitch < min_pitch:
            raise ValueError(
                f"spiral pitch ({self.pitch} um) must be >= 1.5*width ({min_pitch:.1f} um) "
                "to preserve wall clearance between adjacent turns"
            )
        return self


class BlockBifurcationTree(Strict):
    """对称二叉分流/汇流树（1 分 2^levels 等流阻正交网络，自动暴露 {id}_root 与 {id}_leaf_0..N-1 锚点）。"""
    kind: Literal["bifurcation_tree"]
    id: str = Field(min_length=1, max_length=32, pattern=r"^[A-Za-z][A-Za-z0-9_]*$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    levels: int = Field(ge=1, le=6)
    width: Length
    trunk_width: Length | None = None
    stage_length: Length = 800.0
    leaf_pitch: Length = 400.0
    direction: Literal["right", "left", "up", "down"] = "right"

    @model_validator(mode="after")
    def validate_tree(self):
        if self.leaf_pitch <= self.width * 1.2:
            raise ValueError(
                f"bifurcation_tree leaf_pitch ({self.leaf_pitch} um) must be > 1.2*width ({self.width * 1.2:.1f} um)"
            )
        if self.trunk_width is not None and self.trunk_width < self.width:
            raise ValueError("bifurcation_tree trunk_width must be >= branch width")
        return self


class BlockGradientTree(Strict):
    """圣诞树形多级浓度梯度发生器（自动暴露 {id}_in_0.. 与 {id}_out_0.. 锚点）。"""
    kind: Literal["gradient_tree"]
    id: str = Field(min_length=1, max_length=32, pattern=r"^[A-Za-z][A-Za-z0-9_]*$")
    x: Coord = 0.0
    y: Coord = 0.0
    anchor_to: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    dx: Coord = 0.0
    dy: Coord = 0.0
    inlets: int = Field(default=2, ge=2, le=4)
    stages: int = Field(default=3, ge=1, le=6)
    channel_width: Length = 120.0
    pitch_y: Length = 1200.0
    stage_length: Length = 1600.0
    serpentine_cycles: int = Field(default=3, ge=0, le=12)
    serpentine_amplitude: Length = 220.0
    direction: Literal["right", "left"] = "right"

    @model_validator(mode="after")
    def validate_gradient(self):
        if self.pitch_y < max(self.channel_width * 3.0, self.serpentine_amplitude * 2.4 + self.channel_width * 2.0):
            raise ValueError(
                f"gradient_tree pitch_y ({self.pitch_y} um) is too small for channel_width/serpentine_amplitude"
            )
        return self


class BlocksPattern(Strict):
    """将整组 blocks 单元沿 X / Y 方向阵列复制为多组独立流道（如 8 排并联皮肤芯片）。"""
    count_x: int = Field(default=1, ge=1, le=50)
    count_y: int = Field(default=1, ge=1, le=50)
    pitch_x: Length = 1000.0
    pitch_y: Length = 1000.0

    @model_validator(mode="after")
    def validate_pattern(self):
        if self.count_x == 1 and self.count_y == 1:
            raise ValueError("pattern requires count_x > 1 or count_y > 1; omit pattern for a single unit")
        return self


BlockElement = Annotated[
    BlockWell
    | BlockChamber
    | BlockNode
    | BlockChannel
    | BlockLinearArray
    | BlockPillarArray
    | BlockSpiral
    | BlockBifurcationTree
    | BlockGradientTree,
    Field(discriminator="kind"),
]


class Geometry(Strict):
    unit: Literal["um"] = "um"
    channel_height: Length
    outlet_width: Length | None = None
    outlet_length: Length | None = None
    continuous_channel_width: Length | None = None
    continuous_channel_length: Length | None = None
    dispersed_channel_width: Length | None = None
    dispersed_channel_length: Length | None = None
    inlet_port_diameter: Length | None = None
    dispersed_inlet_port_diameter: Length | None = None
    outlet_port_diameter: Length | None = None
    fillet_radius_um: float | None = Field(default=None, ge=0.0, le=5000.0, allow_inf_nan=False)
    segments: list[Segment] | None = Field(default=None, min_length=1, max_length=30)
    transition_angle_deg: float | None = Field(default=None, gt=0, le=90, allow_inf_nan=False)
    branch_angle_deg: float | None = Field(default=None, ge=30, le=150, allow_inf_nan=False)
    elements: list[BlockElement] | None = Field(default=None, min_length=1, max_length=120)
    pattern: BlocksPattern | None = None
    script_code: str | None = Field(default=None, min_length=10, max_length=40_000)
    script_summary: str | None = Field(default=None, max_length=500)
    key_params: dict[str, str] | None = Field(default=None, max_length=20)
    script_params: dict[str, float] | None = Field(default=None, max_length=32)

    @model_validator(mode="after")
    def normalize_fillet(self):
        if self.fillet_radius_um is not None and self.fillet_radius_um <= 0:
            self.fillet_radius_um = 0.0
        if self.script_params is not None:
            cleaned: dict[str, float] = {}
            for k, v in self.script_params.items():
                key = str(k).strip()[:64]
                fv = float(v)
                if not key or not math.isfinite(fv):
                    raise ValueError(f"Invalid script_params entry: {k}={v}")
                cleaned[key] = fv
            self.script_params = cleaned
        return self


class Simulation(Strict):
    physics: Literal["laminar_flow"] = "laminar_flow"
    study_type: Literal["stationary"] = "stationary"
    density_kg_m3: float = Field(gt=0, le=25000, allow_inf_nan=False)
    dynamic_viscosity_pa_s: float = Field(gt=0, le=1000, allow_inf_nan=False)
    inlet_flow_ul_min: list[Annotated[float, Field(gt=0, le=100_000, allow_inf_nan=False)]] = Field(
        min_length=1, max_length=16
    )
    outlet_pressure_pa: float = Field(ge=-1e7, le=1e7, allow_inf_nan=False)
    compute_node_id: str | None = Field(default=None, max_length=128)
    inlet_port_names: list[str] | None = Field(default=None, min_length=1, max_length=16)
    outlet_port_names: list[str] | None = Field(default=None, min_length=1, max_length=16)
    dimension: Literal["2D", "3D"] = "2D"
    mesh_level: int | None = Field(default=None, ge=1, le=9)
    inlet_mode: Literal["flow_rate", "pressure"] = "flow_rate"
    inlet_pressure_pa: list[Annotated[float, Field(ge=-1e7, le=1e7, allow_inf_nan=False)]] | None = Field(
        default=None, min_length=1, max_length=16
    )
    shallow_channel: bool = False
    single_unit_only: bool | None = None

    @model_validator(mode="after")
    def check_port_flow_match(self):
        if self.inlet_mode == "pressure":
            if not self.inlet_pressure_pa:
                raise ValueError("inlet_pressure_pa is required when inlet_mode='pressure'")
            if self.inlet_port_names is not None and len(self.inlet_port_names) != len(self.inlet_pressure_pa):
                raise ValueError(
                    f"inlet_port_names count ({len(self.inlet_port_names)}) must match "
                    f"inlet_pressure_pa count ({len(self.inlet_pressure_pa)})"
                )
        elif self.inlet_port_names is not None and len(self.inlet_port_names) != len(self.inlet_flow_ul_min):
            raise ValueError(
                f"inlet_port_names count ({len(self.inlet_port_names)}) must match "
                f"inlet_flow_ul_min count ({len(self.inlet_flow_ul_min)})"
            )
        return self


class Design(Strict):
    chip_type: Literal["straight", "T_junction", "Y_junction", "modular", "blocks", "script"]
    geometry: Geometry
    simulation: Simulation | None = None

    @model_validator(mode="after")
    def check_topology(self):
        g = self.geometry
        if self.chip_type != "script" and g.script_code is not None:
            raise ValueError("script_code is only supported when chip_type='script'")
        if self.chip_type == "script":
            if not g.script_code or not g.script_code.strip():
                raise ValueError("script design requires non-empty geometry.script_code")
            if g.elements is not None or g.segments is not None:
                raise ValueError("script design uses geometry.script_code rather than elements/segments")
            return self
        if self.chip_type != "blocks" and (g.elements is not None or g.pattern is not None):
            raise ValueError("elements and pattern are only supported when chip_type='blocks'")

        if self.chip_type == "blocks":
            if not g.elements:
                raise ValueError("blocks design requires at least one element in geometry.elements")
            if g.segments is not None:
                raise ValueError("blocks design uses geometry.elements rather than geometry.segments")
            node_ids: set[str] = set()
            used_prefixes: set[str] = set()
            for el in g.elements:
                anchor_ref = getattr(el, "anchor_to", None)
                if anchor_ref is not None and anchor_ref not in node_ids:
                    raise ValueError(
                        f"Element anchor_to='{anchor_ref}' must reference an earlier node or macro-block anchor"
                    )
                if el.kind in ("well", "chamber", "node"):
                    if el.id in node_ids or el.id in used_prefixes:
                        raise ValueError(f"Duplicate element id: {el.id}")
                    node_ids.add(el.id)
                    if el.kind == "chamber":
                        for suffix in ("left", "right", "top", "bottom"):
                            node_ids.add(f"{el.id}_{suffix}")
                elif el.kind == "pillar_array":
                    if el.id in node_ids or el.id in used_prefixes:
                        raise ValueError(f"Duplicate pillar_array id: {el.id}")
                    used_prefixes.add(el.id)
                elif el.kind == "spiral":
                    if el.id in node_ids or el.id in used_prefixes:
                        raise ValueError(f"Duplicate spiral id: {el.id}")
                    used_prefixes.add(el.id)
                    for suffix in ("in", "out"):
                        nid = f"{el.id}_{suffix}"
                        if nid in node_ids:
                            raise ValueError(f"Duplicate spiral anchor id: {nid}")
                        node_ids.add(nid)
                elif el.kind == "bifurcation_tree":
                    if el.id in node_ids or el.id in used_prefixes:
                        raise ValueError(f"Duplicate bifurcation_tree id: {el.id}")
                    used_prefixes.add(el.id)
                    anchors = [f"{el.id}_root", *[f"{el.id}_leaf_{i}" for i in range(1 << el.levels)]]
                    for nid in anchors:
                        if nid in node_ids:
                            raise ValueError(f"Duplicate tree anchor id: {nid}")
                        node_ids.add(nid)
                elif el.kind == "gradient_tree":
                    if el.id in node_ids or el.id in used_prefixes:
                        raise ValueError(f"Duplicate gradient_tree id: {el.id}")
                    used_prefixes.add(el.id)
                    out_count = el.inlets + el.stages
                    anchors = [
                        *[f"{el.id}_in_{i}" for i in range(el.inlets)],
                        *[f"{el.id}_out_{i}" for i in range(out_count)],
                    ]
                    for nid in anchors:
                        if nid in node_ids:
                            raise ValueError(f"Duplicate gradient_tree anchor id: {nid}")
                        node_ids.add(nid)
                elif el.kind == "linear_array":
                    if el.prefix in used_prefixes or el.prefix in node_ids:
                        raise ValueError(f"Duplicate array prefix: {el.prefix}")
                    used_prefixes.add(el.prefix)
                    for ix in range(el.count_x):
                        for iy in range(el.count_y):
                            nid = f"{el.prefix}_{ix}_{iy}"
                            if nid in node_ids:
                                raise ValueError(f"Duplicate expanded array node id: {nid}")
                            node_ids.add(nid)
                            if el.template.kind == "chamber":
                                for suffix in ("left", "right", "top", "bottom"):
                                    node_ids.add(f"{nid}_{suffix}")
            for el in g.elements:
                if el.kind == "channel":
                    if el.from_id not in node_ids:
                        raise ValueError(f"Unknown channel from_id: {el.from_id}")
                    if el.to_id not in node_ids:
                        raise ValueError(f"Unknown channel to_id: {el.to_id}")
            return self

        if self.chip_type == "modular":
            if not g.segments:
                raise ValueError("modular design requires at least one segment")
            if g.dispersed_inlet_port_diameter is not None:
                raise ValueError("dispersed_inlet_port_diameter is only supported for T/Y junctions")
            first, last = g.segments[0], g.segments[-1]
            g.continuous_channel_width = first.width_start if first.kind == "taper" else first.width
            g.continuous_channel_length = first.length or (
                first.cycles * first.pitch if first.kind == "serpentine" else first.width
            )
            g.outlet_width = last.width_end if last.kind == "taper" else last.width
            g.outlet_length = last.length or (
                last.cycles * last.pitch if last.kind == "serpentine" else last.width
            )
            if g.inlet_port_diameter is not None and g.inlet_port_diameter < g.continuous_channel_width:
                raise ValueError("inlet_port_diameter must be >= first segment width")
            if g.outlet_port_diameter is not None and g.outlet_port_diameter < g.outlet_width:
                raise ValueError("outlet_port_diameter must be >= last segment width")
            for seg in g.segments:
                if seg.kind == "side_inlet":
                    if seg.side in ("top", "both"):
                        d_top = (
                            seg.top_port_diameter
                            if seg.top_port_diameter is not None
                            else (seg.port_diameter if seg.port_diameter is not None else g.inlet_port_diameter)
                        )
                        if d_top is not None and d_top < seg.width:
                            raise ValueError(
                                f"side_inlet top port diameter ({d_top} um) must be >= branch width ({seg.width} um)"
                            )
                    if seg.side in ("bottom", "both"):
                        d_bot = (
                            seg.bottom_port_diameter
                            if seg.bottom_port_diameter is not None
                            else (seg.port_diameter if seg.port_diameter is not None else g.inlet_port_diameter)
                        )
                        if d_bot is not None and d_bot < seg.width:
                            raise ValueError(
                                f"side_inlet bottom port diameter ({d_bot} um) must be >= branch width ({seg.width} um)"
                            )
            return self

        if None in (g.outlet_width, g.outlet_length, g.continuous_channel_width, g.continuous_channel_length):
            raise ValueError("Classic templates require continuous and outlet dimensions")
        branch = self.chip_type != "straight"
        if g.branch_angle_deg is not None and self.chip_type != "T_junction":
            raise ValueError("branch_angle_deg is only supported for T_junction")
        if not branch and g.dispersed_inlet_port_diameter is not None:
            raise ValueError("dispersed_inlet_port_diameter is only supported for T/Y junctions")
        if any((v is not None) != branch for v in (g.dispersed_channel_width, g.dispersed_channel_length)):
            raise ValueError("Branch width and length are required only for T/Y junctions")
        if branch:
            if min(g.continuous_channel_length, g.outlet_length, g.dispersed_channel_length) < (
                2 * max(g.continuous_channel_width, g.outlet_width, g.dispersed_channel_width)
            ):
                raise ValueError("For T/Y junctions each arm must be at least twice the widest channel")

        if g.inlet_port_diameter is not None and g.inlet_port_diameter < g.continuous_channel_width:
            raise ValueError("inlet_port_diameter must be >= continuous_channel_width")
        if branch:
            eff_disp_d = (
                g.dispersed_inlet_port_diameter
                if g.dispersed_inlet_port_diameter is not None
                else g.inlet_port_diameter
            )
            if eff_disp_d is not None and eff_disp_d < g.dispersed_channel_width:
                raise ValueError("dispersed inlet port diameter must be >= dispersed_channel_width")
        if g.outlet_port_diameter is not None and g.outlet_port_diameter < g.outlet_width:
            raise ValueError("outlet_port_diameter must be >= outlet_width")

        equal_width = math.isclose(g.continuous_channel_width, g.outlet_width, rel_tol=0.0, abs_tol=1e-6)
        if equal_width:
            g.transition_angle_deg = None
        elif self.chip_type in ("straight", "T_junction"):
            if g.transition_angle_deg is None:
                g.transition_angle_deg = 45.0
            if not math.isclose(g.transition_angle_deg, 90.0, abs_tol=1e-6):
                half_run = abs(g.continuous_channel_width - g.outlet_width) / (
                    4 * math.tan(math.radians(g.transition_angle_deg))
                )
                if half_run >= min(g.continuous_channel_length, g.outlet_length):
                    raise ValueError(
                        "Transition slope exceeds channel length; increase transition_angle_deg or arm length"
                    )

        if self.simulation:
            expected_inlets = 2 if branch else 1
            if self.simulation.inlet_mode == "pressure":
                if len(self.simulation.inlet_pressure_pa or []) != expected_inlets:
                    raise ValueError("Provide one inlet pressure per inlet, in port order")
            elif len(self.simulation.inlet_flow_ul_min) != expected_inlets:
                raise ValueError("Provide one flow rate per inlet, in port order")
        return self


class ProjectInput(Strict):
    name: str = Field(min_length=1, max_length=120)


AgentRole = Literal["main", "cad", "cad_vision", "simulation", "comsol_vision", "review", "analysis"]
ReasoningDepth = Literal["auto", "off", "low", "medium", "high"]


class RunInput(Strict):
    message: str = Field(min_length=1, max_length=5000)
    thread_id: ID | None = None
    parent_version_id: ID | None = None
    model_config_id: ID | None = None
    agent_models: dict[AgentRole, str] = Field(default_factory=dict)
    model: str | None = Field(default=None, min_length=1, max_length=200)
    reasoning_effort: ReasoningDepth = "auto"
    review_level: Literal["fast", "standard", "strict"] = "standard"


class Decision(Strict):
    decision_id: ID
    decision: Literal["approve", "reject"]
    parameters: Design | None = None

    @model_validator(mode="after")
    def check_edit(self):
        if self.decision == "reject" and self.parameters is not None:
            raise ValueError("Parameters can only be supplied when approving")
        return self


class LoginCodeInput(Strict):
    code: str = Field(min_length=1, max_length=256)
