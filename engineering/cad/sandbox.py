"""Restricted Python execution sandbox for Code-as-CAD microfluidic scripts.

Enforces AST whitelisting + restricted builtins + execution timeout so CAD Agent
scripts can use loops, math, and MicrofluidicsKernel without arbitrary OS access.
"""
from __future__ import annotations

import ast
import math
import threading
from typing import Any

import numpy as np

from engineering.cad import components as cad_components
from engineering.cad.radial import radial_bifurcation_tree
from engineering.cad.kernel import Anchor, ChipBuilder, ShapeRef

_ALLOWED_IMPORTS = {
    "math",
    "numpy",
    "engineering.cad.kernel",
    "engineering.cad.components",
}

_FORBIDDEN_ATTRS = {
    "gi_frame",
    "gi_code",
    "cr_frame",
    "cr_code",
    "ag_frame",
    "ag_code",
    "f_globals",
    "f_locals",
    "f_builtins",
    "f_back",
    "f_code",
    "tb_frame",
    "tb_next",
    "func_globals",
    "func_code",
    "format",
    "format_map",
}

_SAFE_NP_NAMES = (
    "pi", "e", "inf", "nan", "newaxis",
    "array", "asarray", "arange", "linspace", "logspace", "geomspace",
    "zeros", "ones", "full", "empty", "zeros_like", "ones_like", "eye",
    "sin", "cos", "tan", "arcsin", "arccos", "arctan", "arctan2", "hypot",
    "sinh", "cosh", "tanh", "deg2rad", "rad2deg", "radians", "degrees",
    "exp", "expm1", "log", "log2", "log10", "log1p", "sqrt", "cbrt", "power",
    "abs", "fabs", "sign", "floor", "ceil", "trunc", "round", "rint", "clip", "mod", "remainder",
    "minimum", "maximum", "fmin", "fmax", "min", "max", "sum", "prod", "mean", "std", "var", "median",
    "argmin", "argmax", "argsort", "sort", "unique", "diff", "cumsum", "cumprod", "gradient",
    "dot", "matmul", "cross", "outer", "inner", "norm", "interp", "polyfit", "polyval",
    "where", "nonzero", "all", "any", "isfinite", "isnan", "isinf", "isclose", "allclose",
    "stack", "vstack", "hstack", "column_stack", "row_stack", "concatenate", "meshgrid",
    "reshape", "transpose", "ravel", "flatten", "tile", "repeat", "flip", "roll",
    "float32", "float64", "int32", "int64", "bool_", "ndarray",
)


class _SafeNumpy:
    """Math-only numpy facade that blocks file I/O, pickle loading, ctypes, and sys/os access."""

    def __init__(self) -> None:
        for attr in _SAFE_NP_NAMES:
            if hasattr(np, attr):
                setattr(self, attr, getattr(np, attr))


_SAFE_NP = _SafeNumpy()

_FORBIDDEN_NAMES = {
    "__import__",
    "open",
    "exec",
    "eval",
    "compile",
    "input",
    "breakpoint",
    "getattr",
    "setattr",
    "delattr",
    "globals",
    "locals",
    "vars",
    "dir",
    "type",
    "object",
    "super",
    "memoryview",
    "bytearray",
}

_SAFE_BUILTINS = {
    "abs": abs,
    "all": all,
    "any": any,
    "bool": bool,
    "dict": dict,
    "enumerate": enumerate,
    "float": float,
    "int": int,
    "isinstance": isinstance,
    "len": len,
    "list": list,
    "max": max,
    "min": min,
    "pow": pow,
    "range": range,
    "reversed": reversed,
    "round": round,
    "set": set,
    "sorted": sorted,
    "str": str,
    "sum": sum,
    "tuple": tuple,
    "zip": zip,
    "ValueError": ValueError,
}


def validate_script_ast(code: str) -> ast.Module:
    if not isinstance(code, str) or not code.strip():
        raise ValueError("CAD script cannot be empty")
    if len(code) > 40_000:
        raise ValueError("CAD script exceeds maximum allowed length (40,000 chars)")
    try:
        tree = ast.parse(code, mode="exec")
    except SyntaxError as exc:
        raise ValueError(f"CAD script syntax error at line {exc.lineno}: {exc.msg}") from exc

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name not in _ALLOWED_IMPORTS:
                    raise ValueError(f"Disallowed import in CAD script: '{alias.name}'")
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if mod not in _ALLOWED_IMPORTS:
                raise ValueError(f"Disallowed import in CAD script: 'from {mod}'")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("__") or node.attr in _FORBIDDEN_ATTRS:
                raise ValueError(f"Disallowed attribute access in CAD script: '{node.attr}'")
        elif isinstance(node, ast.Name):
            if node.id in _FORBIDDEN_NAMES or node.id.startswith("__"):
                raise ValueError(f"Disallowed identifier in CAD script: '{node.id}'")
    return tree


def execute_cad_script_full(
    code: str,
    *,
    channel_height_um: float = 100.0,
    fillet_radius_um: float | None = None,
    timeout_s: float = 5.0,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Execute a restricted `build(chip: ChipBuilder)` script and return `(shapes, ports, annotations)`."""
    tree = validate_script_ast(code)
    compiled = compile(tree, "<flowchip_cad_script>", "exec")

    def _safe_import(name: str, globals_dict=None, locals_dict=None, fromlist=(), level=0):
        if name not in _ALLOWED_IMPORTS:
            raise ImportError(f"Import '{name}' is not allowed in CAD sandbox")
        if name == "math":
            return math
        if name == "numpy":
            return _SAFE_NP
        if name == "engineering.cad.kernel":
            from engineering.cad import kernel
            return kernel
        if name == "engineering.cad.components":
            return cad_components
        raise ImportError(f"Import '{name}' is not allowed")

    safe_builtins = dict(_SAFE_BUILTINS)
    safe_builtins["__import__"] = _safe_import

    namespace: dict[str, Any] = {
        "__builtins__": safe_builtins,
        "math": math,
        "np": _SAFE_NP,
        "ChipBuilder": ChipBuilder,
        "Anchor": Anchor,
        "ShapeRef": ShapeRef,
        "serpentine": cad_components.serpentine,
        "bifurcation_tree": cad_components.bifurcation_tree,
        "radial_bifurcation_tree": radial_bifurcation_tree,
        "gradient_tree": cad_components.gradient_tree,
        "pillar_array": cad_components.pillar_array,
        "spiral": cad_components.spiral,
        "tesla_valve": cad_components.tesla_valve,
    }

    chip = ChipBuilder(channel_height_um=channel_height_um, fillet_radius_um=fillet_radius_um)
    result_box: dict[str, Any] = {}
    error_box: dict[str, BaseException] = {}

    def _run():
        try:
            exec(compiled, namespace, namespace)
            build_fn = namespace.get("build")
            target_chip = chip
            if callable(build_fn):
                build_fn(chip)
            elif "chip" in namespace and isinstance(namespace["chip"], ChipBuilder):
                target_chip = namespace["chip"]
            else:
                raise ValueError("CAD script must define `def build(chip: ChipBuilder):`")
            result_box["output"] = target_chip.build_full()
        except BaseException as exc:
            error_box["exc"] = exc

    worker = threading.Thread(target=_run, daemon=True)
    worker.start()
    worker.join(timeout=max(0.5, float(timeout_s)))
    if worker.is_alive():
        raise TimeoutError(f"CAD script execution exceeded {timeout_s:.1f}s timeout")
    if "exc" in error_box:
        exc = error_box["exc"]
        if isinstance(exc, (ValueError, TimeoutError)):
            raise exc
        raise ValueError(f"CAD script execution failed: {type(exc).__name__}: {exc}") from exc
    return result_box["output"]


def execute_cad_script(
    code: str,
    *,
    channel_height_um: float = 100.0,
    fillet_radius_um: float | None = None,
    timeout_s: float = 5.0,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Execute a restricted `build(chip: ChipBuilder)` script and return `(shapes, ports)`."""
    shapes, ports, _annotations = execute_cad_script_full(
        code,
        channel_height_um=channel_height_um,
        fillet_radius_um=fillet_radius_um,
        timeout_s=timeout_s,
    )
    return shapes, ports
