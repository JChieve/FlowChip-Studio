from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

ID = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Length = Annotated[float, Field(ge=1, le=200_000, allow_inf_nan=False)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Geometry(Strict):
    unit: Literal["um"] = "um"
    outlet_width: Length
    outlet_length: Length
    channel_height: Length
    continuous_channel_width: Length
    continuous_channel_length: Length
    dispersed_channel_width: Length | None = None
    dispersed_channel_length: Length | None = None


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
    chip_type: Literal["straight", "T_junction", "Y_junction"]
    geometry: Geometry
    simulation: Simulation | None = None

    @model_validator(mode="after")
    def check_topology(self):
        g = self.geometry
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
