"""FlowChip Studio v2.0 COMSOL Solver Kernel Package.

Clean facade over the verified COMSOL 6.4 batch solver, MCP server, client,
and outbound compute relay while keeping legacy module paths compatible.
"""
from engineering.comsol.client import (
    active_solver_mode,
    effective_template_version,
    solve_with_comsol,
    solver_capabilities,
    write_artifacts_b64,
)
from engineering.comsol.solver import (
    DEFAULT_TEMPLATE_VERSION,
    OPTIONAL_RESULT_FILES,
    REQUIRED_RESULT_FILES,
    ComsolInstallation,
    detect_comsol,
    generate_java_source,
    run_comsol_job_dir,
    validate_solver_result,
)

__all__ = [
    "ComsolInstallation",
    "DEFAULT_TEMPLATE_VERSION",
    "OPTIONAL_RESULT_FILES",
    "REQUIRED_RESULT_FILES",
    "active_solver_mode",
    "detect_comsol",
    "effective_template_version",
    "generate_java_source",
    "run_comsol_job_dir",
    "solve_with_comsol",
    "solver_capabilities",
    "validate_solver_result",
    "write_artifacts_b64",
]
