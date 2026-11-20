from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ID = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Length = Annotated[float, Field(ge=1, le=200_000, allow_inf_nan=False)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Segment(Strict):
    kind: Literal["straight", "taper", "serpentine", "side_inlet"]
    length: Length | None = None
    width: Length | None = None
    width_start: Length | None = None
    width_end: Length | None = None
    cycles: int | None = Field(default=None, ge=1, le=30)
    amplitude: Length | None = None
    pitch: Length | None = None
    side: Literal["top", "bottom", "both"] | None = None
    branch_length: Length | None = None

    @model_validator(mode="after")
    def validate_segment(self):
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
        elif self.kind == "side_inlet":
            if None in (self.side, self.width, self.branch_length):
                raise ValueError("side_inlet segment requires side, width, and branch_length")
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
    segments: list[Segment] | None = Field(default=None, min_length=1, max_length=30)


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
            first, last = g.segments[0], g.segments[-1]
            g.continuous_channel_width = first.width_start if first.kind == "taper" else first.width
            g.continuous_channel_length = first.length or (first.cycles * first.pitch if first.kind == "serpentine" else first.width)
            g.outlet_width = last.width_end if last.kind == "taper" else last.width
            g.outlet_length = last.length or (last.cycles * last.pitch if last.kind == "serpentine" else last.width)
            return self

        if None in (g.outlet_width, g.outlet_length, g.continuous_channel_width, g.continuous_channel_length):
            raise ValueError("Classic templates require continuous and outlet dimensions")
        branch = self.chip_type != "straight"
        if any((v is not None) != branch for v in (g.dispersed_channel_width, g.dispersed_channel_length)):
            raise ValueError("Branch width and length are required only for T/Y junctions")
        if branch:
            if min(g.continuous_channel_length, g.outlet_length, g.dispersed_channel_length) < (
                2 * max(g.continuous_channel_width, g.outlet_width, g.dispersed_channel_width)
            ):
                raise ValueError("For T/Y junctions each arm must be at least twice the widest channel")
        elif g.continuous_channel_width != g.outlet_width:
            raise ValueError("Straight channel ends must have the same width")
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
