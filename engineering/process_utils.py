"""Cross-platform process-tree termination helper shared by engineering and backend."""
from __future__ import annotations

import platform
import subprocess
from typing import Any


def terminate_process_tree(proc: subprocess.Popen[Any]) -> None:
    """Forcefully terminate a subprocess and all its children."""
    if proc.poll() is not None:
        return
    try:
        if platform.system() == "Windows":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=15,
                check=False,
            )
        else:
            proc.kill()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
    try:
        proc.wait(timeout=10)
    except Exception:
        pass
