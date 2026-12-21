"""Framework-free pure-Python multi-agent pipeline (replaces LangGraph StateGraph).

Supports:
- Short-circuit routing (`qa_only`, `param_tweak`, `simulate_current`, `new_design`)
- Checkpoint resume: resumes directly at `comsol_agent` when user answers a COMSOL clarification
  without re-running `cad_agent` or losing `draft_design`
- Deterministic Geometry Linter + Rule-First COMSOL fast-path
"""
from __future__ import annotations

from typing import Any, Callable

from backend.agents.analyst_agent import run_error_feedback
from backend.agents.cad_agent import run_cad_agent
from backend.agents.comsol_agent import run_comsol_agent
from backend.agents.router_agent import run_router_agent
from backend.agents.state import RunState


def run_pipeline(initial_state: RunState, get_model: Callable[..., Any]) -> RunState:
    state: RunState = dict(initial_state)

    # 1. Breakpoint resume: if previous turn paused at COMSOL clarification with a valid draft_design
    checkpoint = state.get("checkpoint")
    if isinstance(checkpoint, dict) and checkpoint.get("awaiting_stage") == "comsol" and checkpoint.get("draft_design"):
        state["spec"] = checkpoint.get("spec")
        state["draft_design"] = checkpoint.get("draft_design")
        state["cad_summary"] = str(checkpoint.get("cad_summary") or "")
        sim_out = run_comsol_agent(state, get_model)
        state.update(sim_out)
        if state.get("error_info"):
            state.update(run_error_feedback(state, get_model))
        return state

    # 2. Intent Router (fast model)
    router_out = run_router_agent(state, get_model)
    state.update(router_out)
    if state.get("error_info"):
        state.update(run_error_feedback(state, get_model))
        return state

    spec = state.get("spec")
    if not spec or spec.get("intent") == "qa_only":
        return state

    # 3. Direct jump to COMSOL if intent is `simulate_current`
    if spec.get("intent") == "simulate_current":
        sim_out = run_comsol_agent(state, get_model)
        state.update(sim_out)
        if state.get("error_info"):
            state.update(run_error_feedback(state, get_model))
        return state

    # 4. Dual-track CAD Compiler (main model) + deterministic Linter
    cad_out = run_cad_agent(state, get_model)
    state.update(cad_out)
    if state.get("error_info"):
        state.update(run_error_feedback(state, get_model))
        return state

    # 5. Optional downstream COMSOL configuration
    if state.get("draft_design") and spec.get("request_simulation"):
        sim_out = run_comsol_agent(state, get_model)
        state.update(sim_out)
        if state.get("error_info"):
            state.update(run_error_feedback(state, get_model))
        return state

    return state
