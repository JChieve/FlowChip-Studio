import math
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ID = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Length = Annotated[float, Field(ge=1, le=200_000, allow_inf_nan=False)]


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
    segments: list[Segment] | None = Field(default=None, min_length=1, max_length=30)
    transition_angle_deg: float | None = Field(default=None, gt=0, le=90, allow_inf_nan=False)
    branch_angle_deg: float | None = Field(default=None, ge=30, le=150, allow_inf_nan=False)


class Simulation(Strict):
    physics: Literal["laminar_flow"] = "laminar_flow"
    study_type: Literal["stationary"] = "stationary"
    density_kg_m3: float = Field(gt=0, le=25000, allow_inf_nan=False)
    dynamic_viscosity_pa_s: float = Field(gt=0, le=1000, allow_inf_nan=False)
    inlet_flow_ul_min: list[Annotated[float, Field(gt=0, le=100_000, allow_inf_nan=False)]] = Field(
        min_length=1, max_length=2
    )
    outlet_pressure_pa: float = Field(ge=-1e7, le=1e7, allow_inf_nan=False)


class Design(Strict):
    chip_type: Literal["straight", "T_junction", "Y_junction", "modular"]
    geometry: Geometry
    simulation: Simulation | None = None

    @model_validator(mode="after")
    def check_topology(self):
        g = self.geometry
        if self.chip_type == "modular":
            if not g.segments:
                raise ValueError("modular design requires at least one segment")
            if self.simulation is not None:
                raise ValueError("modular design supports CAD generation only (simulation must be null)")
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

        if self.simulation and len(self.simulation.inlet_flow_ul_min) != (2 if branch else 1):
            raise ValueError("Provide one flow rate per inlet, in port order")
        return self


class ProjectInput(Strict):
    name: str = Field(min_length=1, max_length=120)


class RunInput(Strict):
    message: str = Field(min_length=1, max_length=5000)
    thread_id: ID | None = None
    parent_version_id: ID | None = None
    model_config_id: ID | None = None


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
