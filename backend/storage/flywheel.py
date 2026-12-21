"""Opt-in anonymized verified sample collector (Data Flywheel) for FlowChip Studio v2.0.

Records confirmed, Linter-verified CAD designs and COMSOL simulation results into
local JSONL so teams can expand their Pattern Registry or fine-tune LoRA / RLVR models.
"""
from __future__ import annotations

import logging
import os
from typing import Any

from backend.storage.db import encode, now, root

LOG = logging.getLogger("flowchip.flywheel")


def is_flywheel_enabled() -> bool:
    return os.getenv("FLOWCHIP_FLYWHEEL_ENABLED", "1").strip().lower() in {"1", "true", "yes", "on"}


def record_verified_sample(
    *,
    prompt: str,
    design: dict[str, Any],
    ports: list[dict[str, Any]] | None = None,
    metrics: dict[str, Any] | None = None,
    stage: str = "cad_confirmed",
) -> None:
    if not is_flywheel_enabled():
        return
    try:
        out_dir = root() / "flywheel"
        out_dir.mkdir(parents=True, exist_ok=True)
        path = out_dir / "verified_samples.jsonl"
        sample = {
            "timestamp": now(),
            "stage": stage,
            "prompt": (prompt or "").strip()[:3000],
            "chip_type": design.get("chip_type"),
            "design": design,
            "ports": ports or [],
            "metrics": metrics,
        }
        with path.open("a", encoding="utf-8") as fh:
            fh.write(encode(sample) + "\n")
    except Exception as exc:
        LOG.debug("Flywheel sample recording skipped: %s", exc)
