"""Compatibility facade for FlowChip Studio v2.0 Framework-Free Multi-Agent Engine.

All LangChain and LangGraph dependencies have been removed.
"""
from __future__ import annotations

from typing import Any

from backend.agents.analyst_agent import (
    explain_simulation_results,
    run_error_feedback,
    summarize_project_title,
)
from backend.agents.pipeline import run_pipeline
from backend.agents.state import (
    BlocksPatchInput,
    CadScriptInput,
    DesignSpec,
    RunState,
    SimulationSpec,
    apply_blocks_patch,
)
from backend.llm import create_model


def model(*, tier: str = "main"):
    """Default model factory (can be monkeypatched in tests without accepting `tier`)."""
    return create_model(tier=tier)


def _get_model(*, tier: str = "main"):
    try:
        return model(tier=tier)
    except TypeError:
        return model()


class _PipelineGraphAdapter:
    """Drop-in `.invoke(state)` adapter preserving compatibility with legacy callers."""

    def invoke(self, state: RunState) -> RunState:
        return run_pipeline(state, _get_model)


graph = _PipelineGraphAdapter()


def error_feedback(state: RunState) -> RunState:
    return run_error_feedback(state, _get_model)


def explain_results(parameters: dict[str, Any], metrics: dict[str, Any]) -> str:
    return explain_simulation_results(parameters, metrics, _get_model)


def summarize_title(message: str, answer: str = "") -> str:
    return summarize_project_title(message, answer, _get_model)


__all__ = [
    "BlocksPatchInput",
    "CadScriptInput",
    "DesignSpec",
    "RunState",
    "SimulationSpec",
    "apply_blocks_patch",
    "error_feedback",
    "explain_results",
    "graph",
    "model",
    "summarize_title",
]
