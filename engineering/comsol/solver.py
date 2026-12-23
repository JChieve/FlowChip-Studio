"""COMSOL Multiphysics laminar-flow solver engine for FlowChip Studio.

Supports both 2D (default, fast) and 3D (extruded) stationary laminar flow
using native DXF Import (importData + knit=false) -> ConvertToSolid -> Difference
workflow verified against COMSOL 6.4.0.293.
"""
from __future__ import annotations

import ctypes
import json
import logging
import math
import os
import platform
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

import ezdxf

LOG = logging.getLogger("flowchip.comsol_solver")

DEFAULT_TEMPLATE_VERSION = "comsol-laminar-v1"
REQUIRED_RESULT_FILES = (
    "result.json",
    "solver.log",
    "metrics.csv",
    "velocity.png",
    "pressure.png",
    "streamlines.png",
)
OPTIONAL_RESULT_FILES = (
    "sim_field_3d.json",
    "solution.mph",
)

_COMSOL_VER_RE = re.compile(r"comsol\s*(\d+(?:\.\d+)?)", re.IGNORECASE)


@dataclass(frozen=True)
class ComsolInstallation:
    root: Path
    batch_exe: Path
    compile_exe: Path
    version: str


def _query_version(batch_exe: Path) -> str:
    try:
        proc = subprocess.run(
            [str(batch_exe), "--version"],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        out = (proc.stdout or proc.stderr or "").strip()
        first_line = out.splitlines()[0].strip() if out else ""
        if first_line:
            return first_line
    except Exception:
        pass
    return "COMSOL Multiphysics (unknown version)"


def _normalize_batch_from_path(raw: str | Path, *, is_win: bool) -> Path | None:
    """从任意 COMSOL 安装目录或可执行文件路径推导出 comsolbatch(.exe) 路径。"""
    text = str(raw).strip().strip('"').strip("'")
    if not text:
        return None
    # 处理注册表 DisplayIcon 末尾带 ",0" 的情况
    if "," in text and not Path(text).exists():
        text = text.split(",", 1)[0].strip().strip('"')

    p = Path(text)
    batch_name = "comsolbatch.exe" if is_win else "comsolbatch"
    bin_rel = Path("bin/win64") if is_win else Path("bin")

    candidates: list[Path] = []
    if p.is_file():
        if p.name.lower() == batch_name:
            return p.resolve()
        # 例如传入 comsol.exe / comsolcompile.exe
        candidates.append(p.with_name(batch_name))
        for parent in p.parents:
            candidates.append(parent / bin_rel / batch_name)
            candidates.append(parent / "Multiphysics" / bin_rel / batch_name)
            if not is_win:
                candidates.append(parent / "multiphysics" / bin_rel / batch_name)
    elif p.is_dir():
        candidates.extend([
            p / batch_name,
            p / bin_rel / batch_name,
            p / "Multiphysics" / bin_rel / batch_name,
        ])
        if not is_win:
            candidates.append(p / "multiphysics" / bin_rel / batch_name)

    for cand in candidates:
        try:
            if cand.is_file():
                return cand.resolve()
        except OSError:
            continue
    return None


def _extract_exe_from_command(cmd: str) -> str | None:
    """从 Windows 注册表命令行中提取第一个可执行文件路径。"""
    s = cmd.strip()
    if not s:
        return None
    if s.startswith('"'):
        end = s.find('"', 1)
        if end > 1:
            return s[1:end]
    m = re.search(r'([A-Za-z]:\\[^"]*?\.exe)', s, re.IGNORECASE)
    if m:
        return m.group(1)
    return s.split()[0]


def _windows_fixed_drives() -> list[Path]:
    """仅枚举 Windows 本地固定磁盘（DRIVE_FIXED=3），跳过光驱与失联网络盘。"""
    drives: list[Path] = []
    try:
        bitmask = ctypes.windll.kernel32.GetLogicalDrives()
        for i in range(26):
            if bitmask & (1 << i):
                root_str = f"{chr(65 + i)}:\\"
                if ctypes.windll.kernel32.GetDriveTypeW(root_str) == 3:
                    drives.append(Path(root_str))
    except Exception:
        for letter in ("C", "D", "E", "F"):
            p = Path(f"{letter}:\\")
            if p.exists():
                drives.append(p)
    return drives


def _iter_windows_registry_batches() -> Iterable[Path]:
    """从 Windows 注册表（.mph 文件关联 + 卸载列表）探测 comsolbatch.exe。"""
    try:
        import winreg
    except ImportError:
        return

    # 1. .mph 文件关联（最稳，不受自定义安装目录影响）
    try:
        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, ".mph") as k:
            prog_id, _ = winreg.QueryValueEx(k, "")
        if isinstance(prog_id, str) and prog_id.strip():
            with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, rf"{prog_id}\shell\open\command") as k:
                cmd, _ = winreg.QueryValueEx(k, "")
            if isinstance(cmd, str):
                exe = _extract_exe_from_command(cmd)
                if exe:
                    found = _normalize_batch_from_path(exe, is_win=True)
                    if found:
                        yield found
    except OSError:
        pass

    # 2. 软件卸载注册表项
    uninstall_roots = (
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    )
    for hive, subkey_path in uninstall_roots:
        try:
            root_key = winreg.OpenKey(hive, subkey_path)
        except OSError:
            continue
        with root_key:
            idx = 0
            while True:
                try:
                    sub_name = winreg.EnumKey(root_key, idx)
                    idx += 1
                except OSError:
                    break
                try:
                    with winreg.OpenKey(root_key, sub_name) as item_key:
                        display_name, _ = winreg.QueryValueEx(item_key, "DisplayName")
                        if not isinstance(display_name, str) or "comsol" not in display_name.lower():
                            continue
                        for value_name in ("InstallLocation", "DisplayIcon", "UninstallString"):
                            try:
                                val, _ = winreg.QueryValueEx(item_key, value_name)
                            except OSError:
                                continue
                            if not isinstance(val, str) or not val.strip():
                                continue
                            raw_path = _extract_exe_from_command(val) if value_name == "UninstallString" else val
                            if raw_path:
                                found = _normalize_batch_from_path(raw_path, is_win=True)
                                if found:
                                    yield found
                except OSError:
                    continue


def _iter_windows_drive_batches() -> Iterable[Path]:
    """扫描所有本地固定盘符的常见 COMSOL 安装路径。"""
    common_rel_dirs = (
        Path("Program Files") / "COMSOL",
        Path("Program Files (x86)") / "COMSOL",
        Path("COMSOL"),
        Path("Software"),
        Path("Software") / "COMSOL",
        Path("Soft") / "COMSOL",
        Path("App") / "COMSOL",
        Path("Apps") / "COMSOL",
    )
    for drive in _windows_fixed_drives():
        # 扫描盘符根目录下的 COMSOL* 文件夹
        try:
            for top in drive.iterdir():
                if top.is_dir() and "comsol" in top.name.lower():
                    found = _normalize_batch_from_path(top, is_win=True)
                    if found:
                        yield found
        except OSError:
            pass

        for rel in common_rel_dirs:
            base = drive / rel
            if not base.is_dir():
                continue
            found = _normalize_batch_from_path(base, is_win=True)
            if found:
                yield found
            try:
                children = list(base.iterdir())
            except OSError:
                continue
            for child in children:
                if not child.is_dir():
                    continue
                if "comsol" not in base.name.lower() and "comsol" not in child.name.lower():
                    continue
                found = _normalize_batch_from_path(child, is_win=True)
                if found:
                    yield found


def _version_sort_key(batch_path: Path) -> tuple[float, str]:
    """优先选择更高版本的 COMSOL（如 COMSOL64 > COMSOL62）。"""
    m = _COMSOL_VER_RE.search(str(batch_path))
    ver = float(m.group(1)) if m else 0.0
    return (ver, str(batch_path))


def _installation_from_batch(
    batch_path: Path,
    *,
    is_win: bool,
    compile_override: str = "",
) -> ComsolInstallation | None:
    if not batch_path.is_file():
        return None
    compile_name = "comsolcompile.exe" if is_win else "comsolcompile"
    compile_path = Path(compile_override) if compile_override else batch_path.with_name(compile_name)
    if not compile_path.is_file():
        return None
    if is_win and batch_path.parent.name.lower() == "win64" and batch_path.parent.parent.name.lower() == "bin":
        root_dir = batch_path.parent.parent.parent
    elif batch_path.parent.name.lower() == "bin":
        root_dir = batch_path.parent.parent
    else:
        root_dir = batch_path.parent
    return ComsolInstallation(
        root=root_dir,
        batch_exe=batch_path.resolve(),
        compile_exe=compile_path.resolve(),
        version=_query_version(batch_path),
    )


def detect_comsol() -> ComsolInstallation | None:
    is_win = platform.system() == "Windows"
    batch_name = "comsolbatch.exe" if is_win else "comsolbatch"
    compile_env = os.getenv("FLOWCHIP_COMSOL_COMPILE", "").strip()

    # 1. 显式环境变量优先
    for env_key in ("FLOWCHIP_COMSOL_BATCH", "FLOWCHIP_COMSOL_ROOT"):
        val = os.getenv(env_key, "").strip()
        if val:
            batch_path = _normalize_batch_from_path(val, is_win=is_win)
            if batch_path:
                inst = _installation_from_batch(batch_path, is_win=is_win, compile_override=compile_env)
                if inst:
                    return inst

    # 2. 系统 PATH
    for cmd_name in (batch_name, "comsol.exe" if is_win else "comsol"):
        which_hit = shutil.which(cmd_name)
        if which_hit:
            batch_path = _normalize_batch_from_path(which_hit, is_win=is_win)
            if batch_path:
                inst = _installation_from_batch(batch_path, is_win=is_win, compile_override=compile_env)
                if inst:
                    return inst

    # 3. Windows：注册表（.mph 关联 + 卸载表）+ 全本地固定盘符扫描
    if is_win:
        valid_batches: set[Path] = set()
        for cand in _iter_windows_registry_batches():
            if cand.with_name("comsolcompile.exe").is_file():
                valid_batches.add(cand)
        for cand in _iter_windows_drive_batches():
            if cand.with_name("comsolcompile.exe").is_file():
                valid_batches.add(cand)
        if valid_batches:
            best = max(valid_batches, key=_version_sort_key)
            return _installation_from_batch(best, is_win=True, compile_override=compile_env)
        return None

    # 4. Linux / macOS 常见目录
    for base in (Path("/usr/local"), Path("/opt")):
        if not base.is_dir():
            continue
        for child in sorted(base.iterdir(), reverse=True):
            if child.is_dir() and "comsol" in child.name.lower():
                batch_path = _normalize_batch_from_path(child, is_win=False)
                if batch_path:
                    inst = _installation_from_batch(batch_path, is_win=False, compile_override=compile_env)
                    if inst:
                        return inst
    return None


def _dedup_ring(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    clean: list[tuple[float, float]] = []
    for x, y in pts:
        fx, fy = float(x), float(y)
        if not clean or math.hypot(fx - clean[-1][0], fy - clean[-1][1]) > 1e-7:
            clean.append((fx, fy))
    while len(clean) > 3 and math.hypot(clean[0][0] - clean[-1][0], clean[0][1] - clean[-1][1]) < 1e-7:
        clean.pop()
    return clean


def _polygon_area(pts: list[tuple[float, float]]) -> float:
    area2 = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area2 += x1 * y2 - x2 * y1
    return 0.5 * area2


def _ring_bbox(pts: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def _point_in_ring(px: float, py: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / (yj - yi + 1e-30) + xi):
            inside = not inside
        j = i
    return inside


def _ring_contains_ring(outer: list[tuple[float, float]], inner: list[tuple[float, float]]) -> bool:
    ox0, oy0, ox1, oy1 = _ring_bbox(outer)
    ix0, iy0, ix1, iy1 = _ring_bbox(inner)
    if ix0 < ox0 - 1e-4 or ix1 > ox1 + 1e-4 or iy0 < oy0 - 1e-4 or iy1 > oy1 + 1e-4:
        return False
    mx = 0.5 * (inner[0][0] + inner[1][0])
    my = 0.5 * (inner[0][1] + inner[1][1])
    if _point_in_ring(mx, my, outer):
        return True
    return _point_in_ring(inner[0][0], inner[0][1], outer)


def _shapes_from_dxf(dxf_path: Path) -> list[dict[str, Any]]:
    doc = ezdxf.readfile(str(dxf_path))
    msp = doc.modelspace()
    rings: list[dict[str, Any]] = []
    for entity in msp.query("LWPOLYLINE"):
        raw = [(float(p[0]), float(p[1])) for p in entity.get_points("xy")]
        pts = _dedup_ring(raw)
        if len(pts) < 3:
            continue
        area = abs(_polygon_area(pts))
        if area <= 1e-4:
            continue
        layer = str(entity.dxf.get("layer", "0")).strip().upper()
        rings.append({"pts": pts, "area": area, "layer": layer})

    if not rings:
        raise ValueError("No closed LWPOLYLINE found in geometry.dxf")

    has_explicit_hole_layer = any(r["layer"] == "HOLES" or r["layer"].endswith("_HOLES") for r in rings)
    exteriors: list[dict[str, Any]] = []
    holes: list[dict[str, Any]] = []

    if has_explicit_hole_layer:
        for r in rings:
            if r["layer"] == "HOLES" or r["layer"].endswith("_HOLES"):
                holes.append(r)
            else:
                exteriors.append({"exterior": r["pts"], "area": r["area"], "holes": []})
    else:
        for i, ri in enumerate(rings):
            depth = 0
            for j, rj in enumerate(rings):
                if i == j or rj["area"] <= ri["area"]:
                    continue
                if _ring_contains_ring(rj["pts"], ri["pts"]):
                    depth += 1
            if depth % 2 == 0:
                exteriors.append({"exterior": ri["pts"], "area": ri["area"], "holes": []})
            else:
                holes.append(ri)

    for h in holes:
        containers = [
            ext for ext in exteriors
            if ext["area"] > h["area"] and _ring_contains_ring(ext["exterior"], h["pts"])
        ]
        if containers:
            parent = min(containers, key=lambda e: e["area"])
            parent["holes"].append(h["pts"])

    return [{"exterior": ext["exterior"], "holes": ext["holes"]} for ext in exteriors]


def _load_shapes(job_dir: Path) -> list[dict[str, Any]]:
    preview_path = job_dir / "preview.json"
    if preview_path.is_file():
        data = json.loads(preview_path.read_text("utf-8"))
        raw_shapes = data.get("shapes")
        if isinstance(raw_shapes, list) and raw_shapes:
            parsed: list[dict[str, Any]] = []
            for s in raw_shapes:
                if not isinstance(s, dict):
                    continue
                if str(s.get("kind") or "fluid").lower() != "fluid":
                    continue
                ext = _dedup_ring([(float(p[0]), float(p[1])) for p in (s.get("exterior") or [])])
                if len(ext) < 3:
                    continue
                holes = [
                    _dedup_ring([(float(p[0]), float(p[1])) for p in h])
                    for h in (s.get("holes") or [])
                ]
                holes = [h for h in holes if len(h) >= 3]
                parsed.append({"exterior": ext, "holes": holes})
            if parsed:
                return parsed

    dxf_path = job_dir / "geometry.dxf"
    if dxf_path.is_file():
        return _shapes_from_dxf(dxf_path)

    if preview_path.is_file():
        data = json.loads(preview_path.read_text("utf-8"))
        pts = _dedup_ring([(float(p[0]), float(p[1])) for p in (data.get("outline") or [])])
        if len(pts) >= 3:
            return [{"exterior": pts, "holes": []}]

    raise ValueError("Neither valid shapes/outline in preview.json nor geometry.dxf found in job directory")


def _write_rings_dxf(path: Path, rings: list[list[tuple[float, float]]]) -> None:
    doc = ezdxf.new("R2000")
    doc.header["$INSUNITS"] = 13  # micrometers
    msp = doc.modelspace()
    for ring in rings:
        pts = [(float(x), float(y)) for x, y in ring]
        if len(pts) >= 3:
            msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": "0"})
    doc.saveas(path)


def _java_escape_path(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/")


def _port_xy(port: dict[str, Any]) -> tuple[float, float]:
    rc = port.get("reservoir_center_um")
    if isinstance(rc, (list, tuple)) and len(rc) >= 2:
        return float(rc[0]), float(rc[1])
    c = port["center_um"]
    return float(c[0]), float(c[1])


def _point_to_bbox_dist(px: float, py: float, bbox: tuple[float, float, float, float]) -> float:
    x0, y0, x1, y1 = bbox
    dx = max(0.0, x0 - px, px - x1)
    dy = max(0.0, y0 - py, py - y1)
    return math.hypot(dx, dy)


def _match_shape_indices_for_ports(
    shapes: list[dict[str, Any]], target_ports: list[dict[str, Any]]
) -> list[int]:
    if len(shapes) <= 1 or not target_ports:
        return list(range(len(shapes)))
    matched: set[int] = set()
    bboxes = [_ring_bbox(s["exterior"]) for s in shapes]
    for port in target_ports:
        px, py = _port_xy(port)
        found = None
        for idx, s in enumerate(shapes):
            if _point_in_ring(px, py, s["exterior"]):
                found = idx
                break
        if found is None:
            found = min(range(len(shapes)), key=lambda i: _point_to_bbox_dist(px, py, bboxes[i]))
        matched.add(found)
    return sorted(matched)


def _filter_pattern_single_unit(
    parameters: dict[str, Any],
    shapes: list[dict[str, Any]],
    ports: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    geom = parameters.get("geometry") or {}
    sim = parameters.get("simulation") or {}
    pattern = geom.get("pattern")
    if not pattern or len(shapes) <= 1:
        return shapes, ports

    if sim.get("single_unit_only") is False:
        return shapes, ports

    explicit_names = set(sim.get("inlet_port_names") or []) | set(sim.get("outlet_port_names") or [])
    if explicit_names:
        explicit_ports = [p for p in ports if str(p.get("name", "")) in explicit_names]
        if explicit_ports:
            idxs = _match_shape_indices_for_ports(shapes, explicit_ports)
            return [shapes[i] for i in idxs], explicit_ports

    cx = int(pattern.get("count_x") or 1)
    cy = int(pattern.get("count_y") or 1)
    unit0_suffix = "_c0_r0" if (cx > 1 and cy > 1) else ("_r0" if cy > 1 else "_c0")
    unit0_ports = [p for p in ports if str(p.get("name", "")).endswith(unit0_suffix)]
    if unit0_ports:
        idxs = _match_shape_indices_for_ports(shapes, unit0_ports)
        return [shapes[i] for i in idxs], unit0_ports

    return [shapes[0]], ports


def _resolve_inlet_outlet_ports(
    ports: list[dict[str, Any]],
    sim: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if not ports:
        raise ValueError("ports.json defines no ports; ensure inlet/outlet wells or nodes have is_port=true")

    by_name = {str(p.get("name", "")): p for p in ports}

    def _lookup_names(names: list[str], role: str) -> list[dict[str, Any]]:
        resolved: list[dict[str, Any]] = []
        for raw_name in names:
            if raw_name in by_name:
                resolved.append(by_name[raw_name])
                continue
            candidates = [
                p for pname, p in by_name.items()
                if pname in (f"{raw_name}_c0_r0", f"{raw_name}_r0", f"{raw_name}_c0")
            ]
            if len(candidates) == 1:
                resolved.append(candidates[0])
                continue
            raise ValueError(
                f"Configured {role} port '{raw_name}' not found in ports.json "
                f"(available: {list(by_name.keys())})"
            )
        return resolved

    explicit_inlets = sim.get("inlet_port_names")
    explicit_outlets = sim.get("outlet_port_names")

    if explicit_inlets:
        inlet_ports = _lookup_names(list(explicit_inlets), "inlet")
    else:
        inlet_ports = [
            p for p in ports
            if re.match(r"^(inlet|in_|\bin\b|input|feed|sample|sheath)", str(p.get("name", "")).lower())
        ]

    if explicit_outlets:
        outlet_ports = _lookup_names(list(explicit_outlets), "outlet")
    else:
        inlet_names_set = {str(p.get("name", "")) for p in inlet_ports}
        outlet_ports = [
            p for p in ports
            if str(p.get("name", "")) not in inlet_names_set
            and re.match(r"^(outlet|out_|\bout\b|waste|collect|drain)", str(p.get("name", "")).lower())
        ]

    if not inlet_ports or not outlet_ports:
        raise ValueError(
            f"Could not identify both inlet and outlet ports from ports.json "
            f"(available: {[p.get('name') for p in ports]}). "
            "Specify inlet_port_names and outlet_port_names in simulation parameters."
        )
    return inlet_ports, outlet_ports


def validate_simulation_inputs(
    parameters: dict[str, Any],
    ports: list[dict[str, Any]],
    shapes: list[dict[str, Any]] | None = None,
) -> tuple[str, float, float, float, list[float], float]:
    """Validate simulation parameters and ports before generating COMSOL Java code."""
    if not isinstance(parameters, dict):
        raise ValueError("parameters.json must be a JSON object")

    geom = parameters.get("geometry")
    if not isinstance(geom, dict):
        raise ValueError("Design parameters do not contain a valid 'geometry' object")

    sim = parameters.get("simulation")
    if not isinstance(sim, dict) or not sim:
        raise ValueError("Design parameters do not contain simulation settings ('simulation' is missing or null)")

    dimension = str(sim.get("dimension") or "2D").upper()
    if dimension not in {"2D", "3D"}:
        raise ValueError(f"Unsupported simulation dimension: {dimension}")

    try:
        channel_height = float(geom["channel_height"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("Invalid or missing geometry.channel_height") from exc
    if not math.isfinite(channel_height) or channel_height <= 0:
        raise ValueError(f"geometry.channel_height must be positive, got {channel_height}")

    for field in ("density_kg_m3", "dynamic_viscosity_pa_s", "outlet_pressure_pa"):
        if field not in sim or sim[field] is None:
            raise ValueError(f"Missing required simulation parameter '{field}'")
        try:
            val = float(sim[field])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Simulation parameter '{field}' must be numeric") from exc
        if not math.isfinite(val):
            raise ValueError(f"Simulation parameter '{field}' must be finite, got {val}")

    density = float(sim["density_kg_m3"])
    viscosity = float(sim["dynamic_viscosity_pa_s"])
    outlet_pressure = float(sim["outlet_pressure_pa"])

    if density <= 0:
        raise ValueError(f"density_kg_m3 must be > 0, got {density}")
    if viscosity <= 0:
        raise ValueError(f"dynamic_viscosity_pa_s must be > 0, got {viscosity}")

    raw_flows = sim.get("inlet_flow_ul_min")
    if not isinstance(raw_flows, list) or not raw_flows:
        raise ValueError("simulation.inlet_flow_ul_min must be a non-empty list of numbers")

    inlet_flows_ul_min: list[float] = []
    for idx, f in enumerate(raw_flows):
        try:
            fv = float(f)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Invalid inlet_flow_ul_min[{idx}]: {f}") from exc
        if not math.isfinite(fv) or fv <= 0:
            raise ValueError(f"inlet_flow_ul_min[{idx}] must be > 0, got {fv}")
        inlet_flows_ul_min.append(fv)

    _, eff_ports = _filter_pattern_single_unit(parameters, shapes or [], ports)
    inlet_ports, _ = _resolve_inlet_outlet_ports(eff_ports, sim)
    if len(inlet_ports) != len(inlet_flows_ul_min):
        raise ValueError(
            f"Mismatch between inlet ports ({len(inlet_ports)}: {[p.get('name') for p in inlet_ports]}) "
            f"and inlet_flow_ul_min ({len(inlet_flows_ul_min)})"
        )

    # Heuristic laminar flow check (reference only; does not block execution)
    total_q_m3_s = sum(inlet_flows_ul_min) * 1e-9 / 60.0
    h_m = channel_height * 1e-6
    approx_re = (density * total_q_m3_s) / (viscosity * max(h_m, 1e-12))
    if approx_re > 2000.0:
        LOG.warning(
            "Estimated Reynolds number (%.1f) exceeds 2000; steady laminar flow assumption may be invalid.",
            approx_re,
        )

    return dimension, channel_height, density, viscosity, inlet_flows_ul_min, outlet_pressure


def _port_diameter_um(port: dict[str, Any]) -> float | None:
    raw = port.get("port_diameter_um")
    if raw is None:
        raw = port.get("diameter_um")
    if raw is not None:
        val = float(raw)
        if val > 0:
            return val
    nx, ny, _nz = [float(v) for v in port.get("normal", [0.0, 0.0, 1.0])]
    area = float(port.get("area_um2", 0.0) or 0.0)
    if math.hypot(nx, ny) < 1e-6 and area > 0:
        return 2.0 * math.sqrt(area / math.pi)
    return None


def _needs_circular_port(port: dict[str, Any], chip_type: str) -> bool:
    if port.get("port_diameter_um") is not None or port.get("diameter_um") is not None:
        return True
    nx, ny, _nz = [float(v) for v in port.get("normal", [0.0, 0.0, 1.0])]
    return math.hypot(nx, ny) < 1e-6


def _port_box_bounds_3d(port: dict[str, Any], channel_height: float) -> dict[str, float]:
    cx, cy, _cz = [float(v) for v in port["center_um"]]
    nx, ny, _nz = [float(v) for v in port["normal"]]
    norm = math.hypot(nx, ny)
    if norm < 1e-12:
        raise ValueError(f"Invalid horizontal normal for vertical-face port {port.get('name')}")
    nx, ny = nx / norm, ny / norm
    tx, ty = -ny, nx

    area = float(port["area_um2"])
    width = area / max(channel_height, 1e-9)
    eps = max(0.5, min(2.0, 0.05 * min(width, channel_height)))

    half_x = abs(tx) * (width / 2.0) + abs(nx) * eps + eps * 0.25
    half_y = abs(ty) * (width / 2.0) + abs(ny) * eps + eps * 0.25
    return {
        "xmin": cx - half_x,
        "xmax": cx + half_x,
        "ymin": cy - half_y,
        "ymax": cy + half_y,
        "zmin": -eps,
        "zmax": channel_height + eps,
        "area_m2": area * 1e-12,
        "length_m": width * 1e-6,
    }


def _port_stub_spec_3d(port: dict[str, Any], channel_height: float) -> dict[str, float]:
    cx, cy = _port_xy(port)
    port_diam = _port_diameter_um(port)
    if port_diam is not None and port_diam > 0:
        r_stub = 0.80 * (port_diam / 2.0)
    else:
        width_est = float(port.get("area_um2", 0.0)) / max(channel_height, 1e-9)
        r_stub = max(2.0, 0.40 * width_est)

    h_stub = max(channel_height * 0.5, min(channel_height * 2.0, 0.5 * r_stub))
    overlap = min(1.0, 0.1 * channel_height, 0.25 * h_stub)
    z0 = channel_height - overlap
    h_total = h_stub + overlap
    z_top = z0 + h_total

    eps_xy = max(0.5, 0.05 * r_stub)
    eps_z = max(0.5, min(2.0, 0.15 * h_stub))
    area_m2 = math.pi * (r_stub * 1e-6) ** 2

    return {
        "cx": cx,
        "cy": cy,
        "z0": z0,
        "r": r_stub,
        "h": h_total,
        "xmin": cx - r_stub - eps_xy,
        "xmax": cx + r_stub + eps_xy,
        "ymin": cy - r_stub - eps_xy,
        "ymax": cy + r_stub + eps_xy,
        "zmin": z_top - eps_z,
        "zmax": z_top + eps_z,
        "area_m2": area_m2,
    }


def _port_punch_spec_2d(port: dict[str, Any], channel_height: float) -> dict[str, float]:
    """2D concentric inner punch circle inside a circular well/port."""
    cx, cy = _port_xy(port)
    port_diam = _port_diameter_um(port)
    if port_diam is not None and port_diam > 0:
        r_punch = 0.35 * (port_diam / 2.0)
    else:
        width_est = float(port.get("area_um2", 0.0)) / max(channel_height, 1e-9)
        r_punch = max(2.0, 0.25 * width_est)

    eps = max(0.5, 0.10 * r_punch)
    perimeter_m = 2.0 * math.pi * (r_punch * 1e-6)
    area_m2 = perimeter_m * (channel_height * 1e-6)
    return {
        "cx": cx,
        "cy": cy,
        "r": r_punch,
        "xmin": cx - r_punch - eps,
        "xmax": cx + r_punch + eps,
        "ymin": cy - r_punch - eps,
        "ymax": cy + r_punch + eps,
        "area_m2": area_m2,
    }


def _build_dxf_import_block(
    geom_prefix: str,
    outer_dxf_java: str,
    holes_dxf_java: str | None,
    extra_sub_tags: list[str],
    *,
    call_import_data: bool = True,
) -> str:
    """Build COMSOL 6.4 Import(knit=false) -> ConvertToSolid -> Difference block."""
    import_ext_call = f'\n    {geom_prefix}.feature("imp_ext").importData();' if call_import_data else ""
    blocks = [
        f"""
    {geom_prefix}.create("imp_ext", "Import");
    {geom_prefix}.feature("imp_ext").set("filename", "{outer_dxf_java}");{import_ext_call}
    {geom_prefix}.feature("imp_ext").set("knit", false);
    {geom_prefix}.run("imp_ext");
    {geom_prefix}.create("csol_ext", "ConvertToSolid");
    {geom_prefix}.feature("csol_ext").selection("input").set("imp_ext");
    {geom_prefix}.run("csol_ext");"""
    ]

    sub_tags: list[str] = []
    if holes_dxf_java:
        import_holes_call = f'\n    {geom_prefix}.feature("imp_holes").importData();' if call_import_data else ""
        blocks.append(
            f"""
    {geom_prefix}.create("imp_holes", "Import");
    {geom_prefix}.feature("imp_holes").set("filename", "{holes_dxf_java}");{import_holes_call}
    {geom_prefix}.feature("imp_holes").set("knit", false);
    {geom_prefix}.run("imp_holes");
    {geom_prefix}.create("csol_holes", "ConvertToSolid");
    {geom_prefix}.feature("csol_holes").selection("input").set("imp_holes");
    {geom_prefix}.run("csol_holes");"""
        )
        sub_tags.append("csol_holes")

    sub_tags.extend(extra_sub_tags)
    if sub_tags:
        sub_arr = ", ".join(f'"{t}"' for t in sub_tags)
        blocks.append(
            f"""
    {geom_prefix}.create("dif1", "Difference");
    {geom_prefix}.feature("dif1").selection("input").set(new String[]{{"csol_ext"}});
    {geom_prefix}.feature("dif1").selection("input2").set(new String[]{{{sub_arr}}});
    {geom_prefix}.run("dif1");"""
        )
    return "".join(blocks)



def generate_java_source(
    *,
    job_dir: Path,
    parameters: dict[str, Any],
    ports: list[dict[str, Any]],
    shapes: list[dict[str, Any]],
    template_version: str,
    solver_version: str,
    mesh_level: int = 6,
    enable_mesh_check: bool = True,
) -> str:
    """Generate a self-contained COMSOL Java class (`FlowChipSim.java`) for 2D or 3D."""
    chip_type = str(parameters.get("chip_type", ""))
    dimension, channel_height, density, viscosity, inlet_flows_ul_min, outlet_pressure = validate_simulation_inputs(
        parameters, ports, shapes
    )
    channel_height_m = channel_height * 1e-6

    eff_shapes, eff_ports = _filter_pattern_single_unit(parameters, shapes, ports)
    inlet_ports, outlet_ports = _resolve_inlet_outlet_ports(eff_ports, parameters["simulation"])

    outer_rings = [s["exterior"] for s in eff_shapes if len(s.get("exterior") or []) >= 3]
    hole_rings = [h for s in eff_shapes for h in (s.get("holes") or []) if len(h) >= 3]
    if not outer_rings:
        raise ValueError("No valid outer fluid contours available for DXF import")

    outer_dxf = job_dir / "fluid_outer.dxf"
    _write_rings_dxf(outer_dxf, outer_rings)
    outer_dxf_java = _java_escape_path(outer_dxf)

    holes_dxf_java: str | None = None
    if hole_rings:
        holes_dxf = job_dir / "fluid_holes.dxf"
        _write_rings_dxf(holes_dxf, hole_rings)
        holes_dxf_java = _java_escape_path(holes_dxf)

    out_dir_java = _java_escape_path(job_dir)
    safe_template = template_version.replace("\\", "\\\\").replace('"', '\\"')
    safe_solver_ver = solver_version.replace("\\", "\\\\").replace('"', '\\"')
    fine_mesh_level = max(1, mesh_level - 1)
    mesh_check_flag = "true" if enable_mesh_check else "false"
    inlet_count = len(inlet_ports)
    outlet_count = len(outlet_ports)

    if dimension == "2D":
        return _generate_java_2d(
            chip_type=chip_type,
            outer_dxf_java=outer_dxf_java,
            holes_dxf_java=holes_dxf_java,
            inlet_ports=inlet_ports,
            outlet_ports=outlet_ports,
            inlet_flows_ul_min=inlet_flows_ul_min,
            outlet_pressure=outlet_pressure,
            channel_height=channel_height,
            channel_height_m=channel_height_m,
            density=density,
            viscosity=viscosity,
            mesh_level=mesh_level,
            fine_mesh_level=fine_mesh_level,
            mesh_check_flag=mesh_check_flag,
            out_dir_java=out_dir_java,
            safe_template=safe_template,
            safe_solver_ver=safe_solver_ver,
            inlet_count=inlet_count,
            outlet_count=outlet_count,
        )

    return _generate_java_3d(
        chip_type=chip_type,
        outer_dxf_java=outer_dxf_java,
        holes_dxf_java=holes_dxf_java,
        inlet_ports=inlet_ports,
        outlet_ports=outlet_ports,
        inlet_flows_ul_min=inlet_flows_ul_min,
        outlet_pressure=outlet_pressure,
        channel_height=channel_height,
        density=density,
        viscosity=viscosity,
        mesh_level=mesh_level,
        fine_mesh_level=fine_mesh_level,
        mesh_check_flag=mesh_check_flag,
        out_dir_java=out_dir_java,
        safe_template=safe_template,
        safe_solver_ver=safe_solver_ver,
        inlet_count=inlet_count,
        outlet_count=outlet_count,
    )


def _generate_java_2d(
    *,
    chip_type: str,
    outer_dxf_java: str,
    holes_dxf_java: str | None,
    inlet_ports: list[dict[str, Any]],
    outlet_ports: list[dict[str, Any]],
    inlet_flows_ul_min: list[float],
    outlet_pressure: float,
    channel_height: float,
    channel_height_m: float,
    density: float,
    viscosity: float,
    mesh_level: int,
    fine_mesh_level: int,
    mesh_check_flag: str,
    out_dir_java: str,
    safe_template: str,
    safe_solver_ver: str,
    inlet_count: int,
    outlet_count: int,
) -> str:
    punch_blocks: list[str] = []
    punch_tags: list[str] = []
    selection_blocks: list[str] = []
    physics_inlet_blocks: list[str] = []
    physics_outlet_blocks: list[str] = []
    eval_inlet_blocks: list[str] = []
    eval_outlet_blocks: list[str] = []
    inlet_sel_names: list[str] = []

    def _add_port_2d(port: dict[str, Any], sel_name: str, cir_tag: str) -> float:
        if _needs_circular_port(port, chip_type):
            spec = _port_punch_spec_2d(port, channel_height)
            punch_tags.append(cir_tag)
            punch_blocks.append(f"""
    model.component("comp1").geom("geom1").create("{cir_tag}", "Circle");
    model.component("comp1").geom("geom1").feature("{cir_tag}").set("pos", new double[]{{{spec["cx"]:.6f}, {spec["cy"]:.6f}}});
    model.component("comp1").geom("geom1").feature("{cir_tag}").set("r", {spec["r"]:.6f});""")
            box = spec
        else:
            box = _port_box_bounds_3d(port, channel_height)

        safe_pname = str(port.get("name", sel_name)).replace("\\", "\\\\").replace('"', '\\"')
        selection_blocks.append(f"""
    model.component("comp1").selection().create("{sel_name}", "Box");
    model.component("comp1").selection("{sel_name}").set("entitydim", 1);
    model.component("comp1").selection("{sel_name}").set("condition", "inside");
    model.component("comp1").selection("{sel_name}").set("xmin", {box["xmin"]:.6f});
    model.component("comp1").selection("{sel_name}").set("xmax", {box["xmax"]:.6f});
    model.component("comp1").selection("{sel_name}").set("ymin", {box["ymin"]:.6f});
    model.component("comp1").selection("{sel_name}").set("ymax", {box["ymax"]:.6f});
    if (model.component("comp1").selection("{sel_name}").entities().length == 0) {{
      throw new RuntimeException("Failed to select 2D boundary for {safe_pname}");
    }}""")
        return box["area_m2"]

    for idx, (port, flow_ul_min) in enumerate(zip(inlet_ports, inlet_flows_ul_min, strict=True), start=1):
        sel_name = f"sel_inlet_{idx}"
        inlet_sel_names.append(sel_name)
        area_m2 = _add_port_2d(port, sel_name, f"cir_in_{idx}")
        flow_m3_s = flow_ul_min * 1e-9 / 60.0
        mean_vel_m_s = flow_m3_s / max(area_m2, 1e-18)

        physics_inlet_blocks.append(f"""
    model.component("comp1").physics("spf").create("inl{idx}", "InletBoundary", 1);
    model.component("comp1").physics("spf").feature("inl{idx}").selection().named("{sel_name}");
    model.component("comp1").physics("spf").feature("inl{idx}").set("BoundaryCondition", "Velocity");
    model.component("comp1").physics("spf").feature("inl{idx}").set("U0in", "{mean_vel_m_s:.12e}");""")

        eval_inlet_blocks.append(f"""
    model.result().numerical().create("av_p_in_{idx}", "AvLine");
    model.result().numerical("av_p_in_{idx}").selection().named("{sel_name}");
    model.result().numerical("av_p_in_{idx}").set("expr", new String[]{{"p"}});
    model.result().numerical().create("q_in_{idx}", "IntLine");
    model.result().numerical("q_in_{idx}").selection().named("{sel_name}");
    model.result().numerical("q_in_{idx}").set("expr", new String[]{{"-(u*nx+v*ny)*{channel_height_m:.12e}"}});""")

    for idx, port in enumerate(outlet_ports, start=1):
        sel_name = f"sel_outlet_{idx}"
        _add_port_2d(port, sel_name, f"cir_out_{idx}")

        physics_outlet_blocks.append(f"""
    model.component("comp1").physics("spf").create("out{idx}", "OutletBoundary", 1);
    model.component("comp1").physics("spf").feature("out{idx}").selection().named("{sel_name}");
    model.component("comp1").physics("spf").feature("out{idx}").set("p0", "{outlet_pressure:.12g}");""")

        eval_outlet_blocks.append(f"""
    model.result().numerical().create("av_p_out_{idx}", "AvLine");
    model.result().numerical("av_p_out_{idx}").selection().named("{sel_name}");
    model.result().numerical("av_p_out_{idx}").set("expr", new String[]{{"p"}});
    model.result().numerical().create("q_out_{idx}", "IntLine");
    model.result().numerical("q_out_{idx}").selection().named("{sel_name}");
    model.result().numerical("q_out_{idx}").set("expr", new String[]{{"(u*nx+v*ny)*{channel_height_m:.12e}"}});""")

    dxf_block = _build_dxf_import_block(
        'model.component("comp1").geom("geom1")',
        outer_dxf_java,
        holes_dxf_java,
        punch_tags,
        call_import_data=True,
    )
    inlet_sel_array = ", ".join(f'"{name}"' for name in inlet_sel_names)

    return f"""import com.comsol.model.*;
import com.comsol.model.util.*;
import java.io.*;
import java.util.Locale;

public class FlowChipSim {{
  private static double evalScalar(Model model, String tag) {{
    model.result().numerical(tag).setResult();
    double[][] vals = model.result().numerical(tag).getReal();
    if (vals == null || vals.length == 0 || vals[0].length == 0) {{
      throw new RuntimeException("Empty numerical result for " + tag);
    }}
    return vals[0][0];
  }}

  private static double[] evaluateMetrics(Model model, int inletCount, int outletCount) {{
    double maxU = evalScalar(model, "max_u");
    double maxPIn = Double.NEGATIVE_INFINITY;
    double qInTotal = 0.0;
    for (int i = 1; i <= inletCount; i++) {{
      double pIn = evalScalar(model, "av_p_in_" + i);
      double qIn = evalScalar(model, "q_in_" + i);
      if (pIn > maxPIn) maxPIn = pIn;
      qInTotal += qIn;
    }}
    double pOutSum = 0.0;
    double qOutTotal = 0.0;
    for (int j = 1; j <= outletCount; j++) {{
      pOutSum += evalScalar(model, "av_p_out_" + j);
      qOutTotal += evalScalar(model, "q_out_" + j);
    }}
    double pOutAvg = pOutSum / Math.max(outletCount, 1);
    double dp = maxPIn - pOutAvg;
    double massErr = Math.abs(qInTotal - qOutTotal) / Math.max(Math.abs(qInTotal), 1e-18);
    return new double[]{{dp, maxU, massErr, qInTotal, qOutTotal, maxPIn, pOutAvg}};
  }}

  public static Model run() {{
    String outDir = "{out_dir_java}";

    Model model = ModelUtil.create("Model");
    model.component().create("comp1", true);
    model.component("comp1").geom().create("geom1", 2);
    model.component("comp1").geom("geom1").lengthUnit("\\u00b5m");
{"".join(punch_blocks)}
{dxf_block}
    model.component("comp1").geom("geom1").run();

{"".join(selection_blocks)}

    model.component("comp1").selection().create("sel_all_inlets", "Union");
    model.component("comp1").selection("sel_all_inlets").set("entitydim", 1);
    model.component("comp1").selection("sel_all_inlets").set("input", new String[]{{{inlet_sel_array}}});

    model.component("comp1").physics().create("spf", "LaminarFlow", "geom1");
    model.component("comp1").physics("spf").feature("fp1").set("rho_mat", "userdef");
    model.component("comp1").physics("spf").feature("fp1").set("rho", "{density:.12g}");
    model.component("comp1").physics("spf").feature("fp1").set("mu_mat", "userdef");
    model.component("comp1").physics("spf").feature("fp1").set("mu", "{viscosity:.12g}");
{"".join(physics_inlet_blocks)}
{"".join(physics_outlet_blocks)}

    model.component("comp1").mesh().create("mesh1");
    model.component("comp1").mesh("mesh1").autoMeshSize({mesh_level});
    model.component("comp1").mesh("mesh1").run();

    model.study().create("std1");
    model.study("std1").create("stat", "Stationary");
    model.study("std1").run();

    model.result().numerical().create("max_u", "MaxSurface");
    model.result().numerical("max_u").selection().all();
    model.result().numerical("max_u").set("expr", new String[]{{"spf.U"}});
{"".join(eval_inlet_blocks)}
{"".join(eval_outlet_blocks)}

    double[] coarse = evaluateMetrics(model, {inlet_count}, {outlet_count});
    double[] finalMetrics = coarse;
    double meshDelta = 0.0;

    if ({mesh_check_flag}) {{
      model.component("comp1").mesh("mesh1").autoMeshSize({fine_mesh_level});
      model.component("comp1").mesh("mesh1").run();
      model.study("std1").run();
      double[] fine = evaluateMetrics(model, {inlet_count}, {outlet_count});
      meshDelta = Math.abs(fine[0] - coarse[0]) / Math.max(Math.abs(fine[0]), 1e-12);
      finalMetrics = fine;
    }}

    model.result().create("pg_vel", "PlotGroup2D");
    model.result("pg_vel").label("Velocity Magnitude (m/s) [2D]");
    model.result("pg_vel").create("surf1", "Surface");
    model.result("pg_vel").feature("surf1").set("expr", "spf.U");
    model.result("pg_vel").run();

    model.result().export().create("img_vel", "Image2D");
    model.result().export("img_vel").set("plotgroup", "pg_vel");
    model.result().export("img_vel").set("imagetype", "png");
    model.result().export("img_vel").set("width", 1200);
    model.result().export("img_vel").set("height", 800);
    model.result().export("img_vel").set("pngfilename", outDir + "/velocity.png");
    model.result().export("img_vel").run();

    model.result().create("pg_pres", "PlotGroup2D");
    model.result("pg_pres").label("Pressure (Pa) [2D]");
    model.result("pg_pres").create("surf1", "Surface");
    model.result("pg_pres").feature("surf1").set("expr", "p");
    model.result("pg_pres").run();

    model.result().export().create("img_pres", "Image2D");
    model.result().export("img_pres").set("plotgroup", "pg_pres");
    model.result().export("img_pres").set("imagetype", "png");
    model.result().export("img_pres").set("width", 1200);
    model.result().export("img_pres").set("height", 800);
    model.result().export("img_pres").set("pngfilename", outDir + "/pressure.png");
    model.result().export("img_pres").run();

    model.result().create("pg_str", "PlotGroup2D");
    model.result("pg_str").label("Velocity Streamlines [2D]");
    model.result("pg_str").create("str1", "Streamline");
    model.result("pg_str").feature("str1").set("expr", new String[]{{"u", "v"}});
    model.result("pg_str").feature("str1").set("posmethod", "start");
    model.result("pg_str").feature("str1").selection().named("sel_all_inlets");
    model.result("pg_str").feature("str1").set("number", 24);
    model.result("pg_str").feature("str1").create("col1", "Color");
    model.result("pg_str").feature("str1").feature("col1").set("expr", "spf.U");
    model.result("pg_str").run();

    model.result().export().create("img_str", "Image2D");
    model.result().export("img_str").set("plotgroup", "pg_str");
    model.result().export("img_str").set("imagetype", "png");
    model.result().export("img_str").set("width", 1200);
    model.result().export("img_str").set("height", 800);
    model.result().export("img_str").set("pngfilename", outDir + "/streamlines.png");
    model.result().export("img_str").run();

    try {{
      model.result().export().create("exp_field", "Data");
      model.result().export("exp_field").set("expr", new String[]{{"spf.U", "p"}});
      model.result().export("exp_field").set("unit", new String[]{{"m/s", "Pa"}});
      try {{
        model.result().export("exp_field").set("struct", "sectionwise");
      }} catch (Exception ignored) {{
        try {{ model.result().export("exp_field").set("dataformat", "sectionwise"); }} catch (Exception ignored2) {{}}
      }}
      model.result().export("exp_field").set("filename", outDir + "/field_raw.txt");
      model.result().export("exp_field").run();
    }} catch (Exception ex) {{
      System.err.println("FLOWCHIP_3D_FIELD_WARN:" + ex.toString());
    }}
    try {{
      model.result().export().create("exp_str", "pg_str", "str1", "Plot");
      model.result().export("exp_str").set("exporttype", "text");
      model.result().export("exp_str").set("filename", outDir + "/streamlines_raw.txt");
      model.result().export("exp_str").run();
    }} catch (Exception ex) {{
      System.err.println("FLOWCHIP_3D_STREAM_WARN:" + ex.toString());
    }}

    try {{
      model.save(outDir + "/solution.mph");
    }} catch (IOException e) {{
      throw new RuntimeException("Failed to save solution.mph", e);
    }}

    String jsonLine = String.format(
        Locale.US,
        "{{\\"converged\\":true,\\"dimension\\":\\"2D\\",\\"template_version\\":\\"{safe_template}\\",\\"solver_version\\":\\"{safe_solver_ver}\\",\\"metrics\\":{{\\"pressure_drop_pa\\":%.10g,\\"max_velocity_m_s\\":%.10g,\\"mass_balance_error_fraction\\":%.10g,\\"mesh_refinement_delta_fraction\\":%.10g,\\"inlet_flow_m3_s\\":%.10g,\\"outlet_flow_m3_s\\":%.10g,\\"inlet_avg_pressure_pa\\":%.10g,\\"outlet_avg_pressure_pa\\":%.10g}}}}",
        finalMetrics[0], finalMetrics[1], finalMetrics[2], meshDelta, finalMetrics[3], finalMetrics[4], finalMetrics[5], finalMetrics[6]
    );
    System.out.println("FLOWCHIP_RESULT_JSON:" + jsonLine);
    return model;
  }}

  public static void main(String[] args) {{
    run();
  }}
}}
"""


def _generate_java_3d(
    *,
    chip_type: str,
    outer_dxf_java: str,
    holes_dxf_java: str | None,
    inlet_ports: list[dict[str, Any]],
    outlet_ports: list[dict[str, Any]],
    inlet_flows_ul_min: list[float],
    outlet_pressure: float,
    channel_height: float,
    density: float,
    viscosity: float,
    mesh_level: int,
    fine_mesh_level: int,
    mesh_check_flag: str,
    out_dir_java: str,
    safe_template: str,
    safe_solver_ver: str,
    inlet_count: int,
    outlet_count: int,
) -> str:
    wp_dxf_block = _build_dxf_import_block(
        'model.component("comp1").geom("geom1").feature("wp1").geom()',
        outer_dxf_java,
        holes_dxf_java,
        [],
        call_import_data=False,
    )
    stub_geom_blocks: list[str] = []
    stub_tags: list[str] = []
    selection_blocks: list[str] = []
    physics_inlet_blocks: list[str] = []
    physics_outlet_blocks: list[str] = []
    eval_inlet_blocks: list[str] = []
    eval_outlet_blocks: list[str] = []
    inlet_sel_names: list[str] = []

    def _add_port_3d(port: dict[str, Any], sel_name: str, cyl_tag: str) -> float:
        if _needs_circular_port(port, chip_type):
            spec = _port_stub_spec_3d(port, channel_height)
            stub_tags.append(cyl_tag)
            stub_geom_blocks.append(f"""
    model.component("comp1").geom("geom1").create("{cyl_tag}", "Cylinder");
    model.component("comp1").geom("geom1").feature("{cyl_tag}").set("pos", new double[]{{{spec["cx"]:.6f}, {spec["cy"]:.6f}, {spec["z0"]:.6f}}});
    model.component("comp1").geom("geom1").feature("{cyl_tag}").set("r", {spec["r"]:.6f});
    model.component("comp1").geom("geom1").feature("{cyl_tag}").set("h", {spec["h"]:.6f});""")
            box = spec
        else:
            box = _port_box_bounds_3d(port, channel_height)

        safe_pname = str(port.get("name", sel_name)).replace("\\", "\\\\").replace('"', '\\"')
        selection_blocks.append(f"""
    model.component("comp1").selection().create("{sel_name}", "Box");
    model.component("comp1").selection("{sel_name}").set("entitydim", 2);
    model.component("comp1").selection("{sel_name}").set("condition", "inside");
    model.component("comp1").selection("{sel_name}").set("xmin", {box["xmin"]:.6f});
    model.component("comp1").selection("{sel_name}").set("xmax", {box["xmax"]:.6f});
    model.component("comp1").selection("{sel_name}").set("ymin", {box["ymin"]:.6f});
    model.component("comp1").selection("{sel_name}").set("ymax", {box["ymax"]:.6f});
    model.component("comp1").selection("{sel_name}").set("zmin", {box["zmin"]:.6f});
    model.component("comp1").selection("{sel_name}").set("zmax", {box["zmax"]:.6f});
    if (model.component("comp1").selection("{sel_name}").entities().length == 0) {{
      throw new RuntimeException("Failed to select 3D boundary for {safe_pname}");
    }}""")
        return box["area_m2"]

    for idx, (port, flow_ul_min) in enumerate(zip(inlet_ports, inlet_flows_ul_min, strict=True), start=1):
        sel_name = f"sel_inlet_{idx}"
        inlet_sel_names.append(sel_name)
        area_m2 = _add_port_3d(port, sel_name, f"cyl_in_{idx}")
        flow_m3_s = flow_ul_min * 1e-9 / 60.0
        mean_vel_m_s = flow_m3_s / max(area_m2, 1e-18)

        physics_inlet_blocks.append(f"""
    model.component("comp1").physics("spf").create("inl{idx}", "InletBoundary", 2);
    model.component("comp1").physics("spf").feature("inl{idx}").selection().named("{sel_name}");
    model.component("comp1").physics("spf").feature("inl{idx}").set("BoundaryCondition", "Velocity");
    model.component("comp1").physics("spf").feature("inl{idx}").set("U0in", "{mean_vel_m_s:.12e}");""")

        eval_inlet_blocks.append(f"""
    model.result().numerical().create("av_p_in_{idx}", "AvSurface");
    model.result().numerical("av_p_in_{idx}").selection().named("{sel_name}");
    model.result().numerical("av_p_in_{idx}").set("expr", new String[]{{"p"}});
    model.result().numerical().create("q_in_{idx}", "IntSurface");
    model.result().numerical("q_in_{idx}").selection().named("{sel_name}");
    model.result().numerical("q_in_{idx}").set("expr", new String[]{{"-(u*nx+v*ny+w*nz)"}});""")

    for idx, port in enumerate(outlet_ports, start=1):
        sel_name = f"sel_outlet_{idx}"
        _add_port_3d(port, sel_name, f"cyl_out_{idx}")

        physics_outlet_blocks.append(f"""
    model.component("comp1").physics("spf").create("out{idx}", "OutletBoundary", 2);
    model.component("comp1").physics("spf").feature("out{idx}").selection().named("{sel_name}");
    model.component("comp1").physics("spf").feature("out{idx}").set("p0", "{outlet_pressure:.12g}");""")

        eval_outlet_blocks.append(f"""
    model.result().numerical().create("av_p_out_{idx}", "AvSurface");
    model.result().numerical("av_p_out_{idx}").selection().named("{sel_name}");
    model.result().numerical("av_p_out_{idx}").set("expr", new String[]{{"p"}});
    model.result().numerical().create("q_out_{idx}", "IntSurface");
    model.result().numerical("q_out_{idx}").selection().named("{sel_name}");
    model.result().numerical("q_out_{idx}").set("expr", new String[]{{"u*nx+v*ny+w*nz"}});""")

    if stub_tags:
        union_inputs = ", ".join(f'"{t}"' for t in ["ext1", *stub_tags])
        stub_geom_blocks.append(f"""
    model.component("comp1").geom("geom1").create("uni_fluid", "Union");
    model.component("comp1").geom("geom1").feature("uni_fluid").selection("input").set(new String[]{{{union_inputs}}});
    model.component("comp1").geom("geom1").feature("uni_fluid").set("intbnd", false);""")

    inlet_sel_array = ", ".join(f'"{name}"' for name in inlet_sel_names)
    mid_z = channel_height / 2.0

    return f"""import com.comsol.model.*;
import com.comsol.model.util.*;
import java.io.*;
import java.util.Locale;

public class FlowChipSim {{
  private static double evalScalar(Model model, String tag) {{
    model.result().numerical(tag).setResult();
    double[][] vals = model.result().numerical(tag).getReal();
    if (vals == null || vals.length == 0 || vals[0].length == 0) {{
      throw new RuntimeException("Empty numerical result for " + tag);
    }}
    return vals[0][0];
  }}

  private static double[] evaluateMetrics(Model model, int inletCount, int outletCount) {{
    double maxU = evalScalar(model, "max_u");
    double maxPIn = Double.NEGATIVE_INFINITY;
    double qInTotal = 0.0;
    for (int i = 1; i <= inletCount; i++) {{
      double pIn = evalScalar(model, "av_p_in_" + i);
      double qIn = evalScalar(model, "q_in_" + i);
      if (pIn > maxPIn) maxPIn = pIn;
      qInTotal += qIn;
    }}
    double pOutSum = 0.0;
    double qOutTotal = 0.0;
    for (int j = 1; j <= outletCount; j++) {{
      pOutSum += evalScalar(model, "av_p_out_" + j);
      qOutTotal += evalScalar(model, "q_out_" + j);
    }}
    double pOutAvg = pOutSum / Math.max(outletCount, 1);
    double dp = maxPIn - pOutAvg;
    double massErr = Math.abs(qInTotal - qOutTotal) / Math.max(Math.abs(qInTotal), 1e-18);
    return new double[]{{dp, maxU, massErr, qInTotal, qOutTotal, maxPIn, pOutAvg}};
  }}

  public static Model run() {{
    String outDir = "{out_dir_java}";

    Model model = ModelUtil.create("Model");
    model.component().create("comp1", true);
    model.component("comp1").geom().create("geom1", 3);
    model.component("comp1").geom("geom1").lengthUnit("\\u00b5m");

    model.component("comp1").geom("geom1").create("wp1", "WorkPlane");
    model.component("comp1").geom("geom1").feature("wp1").set("unite", true);
{wp_dxf_block}

    model.component("comp1").geom("geom1").create("ext1", "Extrude");
    model.component("comp1").geom("geom1").feature("ext1").set("distance", new String[]{{"{channel_height:.6f}"}});
    model.component("comp1").geom("geom1").feature("ext1").selection("input").set(new String[]{{"wp1"}});
{"".join(stub_geom_blocks)}
    model.component("comp1").geom("geom1").run();

{"".join(selection_blocks)}

    model.component("comp1").selection().create("sel_all_inlets", "Union");
    model.component("comp1").selection("sel_all_inlets").set("entitydim", 2);
    model.component("comp1").selection("sel_all_inlets").set("input", new String[]{{{inlet_sel_array}}});

    model.component("comp1").physics().create("spf", "LaminarFlow", "geom1");
    model.component("comp1").physics("spf").feature("fp1").set("rho_mat", "userdef");
    model.component("comp1").physics("spf").feature("fp1").set("rho", "{density:.12g}");
    model.component("comp1").physics("spf").feature("fp1").set("mu_mat", "userdef");
    model.component("comp1").physics("spf").feature("fp1").set("mu", "{viscosity:.12g}");
{"".join(physics_inlet_blocks)}
{"".join(physics_outlet_blocks)}

    model.component("comp1").mesh().create("mesh1");
    model.component("comp1").mesh("mesh1").autoMeshSize({mesh_level});
    model.component("comp1").mesh("mesh1").run();

    model.study().create("std1");
    model.study("std1").create("stat", "Stationary");
    model.study("std1").run();

    model.result().numerical().create("max_u", "MaxVolume");
    model.result().numerical("max_u").selection().all();
    model.result().numerical("max_u").set("expr", new String[]{{"spf.U"}});
{"".join(eval_inlet_blocks)}
{"".join(eval_outlet_blocks)}

    double[] coarse = evaluateMetrics(model, {inlet_count}, {outlet_count});
    double[] finalMetrics = coarse;
    double meshDelta = 0.0;

    if ({mesh_check_flag}) {{
      model.component("comp1").mesh("mesh1").autoMeshSize({fine_mesh_level});
      model.component("comp1").mesh("mesh1").run();
      model.study("std1").run();
      double[] fine = evaluateMetrics(model, {inlet_count}, {outlet_count});
      meshDelta = Math.abs(fine[0] - coarse[0]) / Math.max(Math.abs(fine[0]), 1e-12);
      finalMetrics = fine;
    }}

    model.result().create("pg_vel", "PlotGroup3D");
    model.result("pg_vel").label("Velocity Magnitude (m/s) [3D]");
    model.result("pg_vel").create("slc1", "Slice");
    model.result("pg_vel").feature("slc1").set("expr", "spf.U");
    model.result("pg_vel").feature("slc1").set("quickplane", "xy");
    model.result("pg_vel").feature("slc1").set("quickzmethod", "coord");
    model.result("pg_vel").feature("slc1").set("quickz", "{mid_z:.6f}[um]");
    model.result("pg_vel").run();

    model.result().export().create("img_vel", "Image3D");
    model.result().export("img_vel").set("plotgroup", "pg_vel");
    model.result().export("img_vel").set("imagetype", "png");
    model.result().export("img_vel").set("width", 1200);
    model.result().export("img_vel").set("height", 800);
    model.result().export("img_vel").set("pngfilename", outDir + "/velocity.png");
    model.result().export("img_vel").run();

    model.result().create("pg_pres", "PlotGroup3D");
    model.result("pg_pres").label("Pressure (Pa) [3D]");
    model.result("pg_pres").create("slc1", "Slice");
    model.result("pg_pres").feature("slc1").set("expr", "p");
    model.result("pg_pres").feature("slc1").set("quickplane", "xy");
    model.result("pg_pres").feature("slc1").set("quickzmethod", "coord");
    model.result("pg_pres").feature("slc1").set("quickz", "{mid_z:.6f}[um]");
    model.result("pg_pres").run();

    model.result().export().create("img_pres", "Image3D");
    model.result().export("img_pres").set("plotgroup", "pg_pres");
    model.result().export("img_pres").set("imagetype", "png");
    model.result().export("img_pres").set("width", 1200);
    model.result().export("img_pres").set("height", 800);
    model.result().export("img_pres").set("pngfilename", outDir + "/pressure.png");
    model.result().export("img_pres").run();

    model.result().create("pg_str", "PlotGroup3D");
    model.result("pg_str").label("Velocity Streamlines [3D]");
    model.result("pg_str").create("str1", "Streamline");
    model.result("pg_str").feature("str1").set("expr", new String[]{{"u", "v", "w"}});
    model.result("pg_str").feature("str1").set("posmethod", "start");
    model.result("pg_str").feature("str1").selection().named("sel_all_inlets");
    model.result("pg_str").feature("str1").set("number", 24);
    model.result("pg_str").feature("str1").create("col1", "Color");
    model.result("pg_str").feature("str1").feature("col1").set("expr", "spf.U");
    model.result("pg_str").run();

    model.result().export().create("img_str", "Image3D");
    model.result().export("img_str").set("plotgroup", "pg_str");
    model.result().export("img_str").set("imagetype", "png");
    model.result().export("img_str").set("width", 1200);
    model.result().export("img_str").set("height", 800);
    model.result().export("img_str").set("pngfilename", outDir + "/streamlines.png");
    model.result().export("img_str").run();

    try {{
      model.result().dataset().create("cpl_mid", "CutPlane");
      model.result().dataset("cpl_mid").set("quickplane", "xy");
      model.result().dataset("cpl_mid").set("quickz", "{mid_z:.6f}[um]");
      model.result().export().create("exp_field", "Data");
      model.result().export("exp_field").set("data", "cpl_mid");
      model.result().export("exp_field").set("expr", new String[]{{"spf.U", "p"}});
      model.result().export("exp_field").set("unit", new String[]{{"m/s", "Pa"}});
      try {{
        model.result().export("exp_field").set("struct", "sectionwise");
      }} catch (Exception ignored) {{
        try {{ model.result().export("exp_field").set("dataformat", "sectionwise"); }} catch (Exception ignored2) {{}}
      }}
      model.result().export("exp_field").set("filename", outDir + "/field_raw.txt");
      model.result().export("exp_field").run();
    }} catch (Exception ex) {{
      System.err.println("FLOWCHIP_3D_FIELD_WARN:" + ex.toString());
    }}
    try {{
      model.result().export().create("exp_str", "pg_str", "str1", "Plot");
      model.result().export("exp_str").set("exporttype", "text");
      model.result().export("exp_str").set("filename", outDir + "/streamlines_raw.txt");
      model.result().export("exp_str").run();
    }} catch (Exception ex) {{
      System.err.println("FLOWCHIP_3D_STREAM_WARN:" + ex.toString());
    }}

    try {{
      model.save(outDir + "/solution.mph");
    }} catch (IOException e) {{
      throw new RuntimeException("Failed to save solution.mph", e);
    }}

    String jsonLine = String.format(
        Locale.US,
        "{{\\"converged\\":true,\\"dimension\\":\\"3D\\",\\"template_version\\":\\"{safe_template}\\",\\"solver_version\\":\\"{safe_solver_ver}\\",\\"metrics\\":{{\\"pressure_drop_pa\\":%.10g,\\"max_velocity_m_s\\":%.10g,\\"mass_balance_error_fraction\\":%.10g,\\"mesh_refinement_delta_fraction\\":%.10g,\\"inlet_flow_m3_s\\":%.10g,\\"outlet_flow_m3_s\\":%.10g,\\"inlet_avg_pressure_pa\\":%.10g,\\"outlet_avg_pressure_pa\\":%.10g}}}}",
        finalMetrics[0], finalMetrics[1], finalMetrics[2], meshDelta, finalMetrics[3], finalMetrics[4], finalMetrics[5], finalMetrics[6]
    );
    System.out.println("FLOWCHIP_RESULT_JSON:" + jsonLine);
    return model;
  }}

  public static void main(String[] args) {{
    run();
  }}
}}
"""


def mass_balance_limit() -> float:
    limit = float(os.getenv("FLOWCHIP_MASS_BALANCE_LIMIT", "0.01"))
    if not 0 < limit < 1:
        raise ValueError("FLOWCHIP_MASS_BALANCE_LIMIT must be a fraction between 0 and 1")
    return limit


def validate_solver_result(result: dict[str, Any], template_version: str) -> dict[str, Any]:
    metrics = result.get("metrics")
    if (
        result.get("converged") is not True
        or result.get("template_version") != template_version
        or not isinstance(result.get("solver_version"), str)
        or not result["solver_version"]
        or not isinstance(metrics, dict)
        or any(
            type(metrics.get(key)) not in (int, float) or not math.isfinite(metrics[key])
            for key in (
                "pressure_drop_pa",
                "max_velocity_m_s",
                "mass_balance_error_fraction",
                "mesh_refinement_delta_fraction",
            )
        )
        or not 0 <= metrics["mass_balance_error_fraction"] <= mass_balance_limit()
        or not 0 <= metrics["mesh_refinement_delta_fraction"] <= 0.05
        or metrics["max_velocity_m_s"] <= 0
    ):
        raise ValueError(f"Solver validation failed: {result}")
    return result


def _terminate_process_tree(proc: subprocess.Popen[str]) -> None:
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


def _run_subprocess(
    cmd: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    timeout: int,
) -> tuple[int, str, str]:
    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
        return proc.returncode, stdout or "", stderr or ""
    except subprocess.TimeoutExpired:
        _terminate_process_tree(proc)
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=timeout) from None


def run_comsol_job_dir(
    job_dir: Path,
    template_version: str = DEFAULT_TEMPLATE_VERSION,
    *,
    timeout: int | None = None,
    mesh_level: int | None = None,
    enable_mesh_check: bool | None = None,
) -> dict[str, Any]:
    install = detect_comsol()
    if install is None:
        raise RuntimeError(
            "Local COMSOL installation not found. Set FLOWCHIP_COMSOL_ROOT or FLOWCHIP_COMSOL_BATCH."
        )

    job_dir = job_dir.resolve()
    parameters = json.loads((job_dir / "parameters.json").read_text("utf-8"))
    ports_payload = json.loads((job_dir / "ports.json").read_text("utf-8"))
    ports = ports_payload["ports"] if isinstance(ports_payload, dict) else ports_payload
    shapes = _load_shapes(job_dir)
    validate_simulation_inputs(parameters, ports, shapes)

    sim_mesh = (parameters.get("simulation") or {}).get("mesh_level")
    if mesh_level is not None:
        eff_mesh = mesh_level
    elif isinstance(sim_mesh, int) and 1 <= sim_mesh <= 9:
        eff_mesh = sim_mesh
    else:
        eff_mesh = int(os.getenv("FLOWCHIP_COMSOL_MESH_LEVEL", "6"))

    eff_mesh_check = (
        enable_mesh_check
        if enable_mesh_check is not None
        else os.getenv("FLOWCHIP_COMSOL_MESH_CHECK", "1").strip().lower() not in {"0", "false", "no"}
    )
    eff_timeout = timeout if timeout is not None else int(os.getenv("FLOWCHIP_SOLVER_TIMEOUT", "1800"))

    java_src = generate_java_source(
        job_dir=job_dir,
        parameters=parameters,
        ports=ports,
        shapes=shapes,
        template_version=template_version,
        solver_version=install.version,
        mesh_level=eff_mesh,
        enable_mesh_check=eff_mesh_check,
    )

    java_file = job_dir / "FlowChipSim.java"
    class_file = job_dir / "FlowChipSim.class"
    batch_log = job_dir / "comsol_batch.log"
    solver_log = job_dir / "solver.log"
    java_file.write_text(java_src, encoding="utf-8")

    safe_env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("FLOWCHIP_") and k not in {"DASHSCOPE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"}
    }

    log_chunks: list[str] = [
        f"[FlowChip COMSOL] version={install.version}",
        f"[FlowChip COMSOL] root={install.root}",
        f"[FlowChip COMSOL] dimension={(parameters.get('simulation') or {}).get('dimension', '2D')}, mesh_level={eff_mesh}, mesh_check={eff_mesh_check}",
    ]

    try:
        comp_cmd = [str(install.compile_exe), str(java_file)]
        log_chunks.append(f"[FlowChip COMSOL] compile: {' '.join(comp_cmd)}")
        comp_rc, comp_out, comp_err = _run_subprocess(
            comp_cmd,
            cwd=job_dir,
            env=safe_env,
            timeout=min(180, eff_timeout),
        )
        if comp_out:
            log_chunks.append(comp_out)
        if comp_err:
            log_chunks.append(comp_err)
        if comp_rc != 0 or not class_file.is_file():
            tail = "\n".join("\n".join(log_chunks).splitlines()[-25:])
            raise RuntimeError(f"comsolcompile failed (exit={comp_rc}):\n{tail}")

        batch_cmd = [
            str(install.batch_exe),
            "-inputfile",
            str(class_file),
            "-batchlog",
            str(batch_log),
        ]
        cores = os.getenv("FLOWCHIP_COMSOL_CORES", "").strip()
        if cores and re.fullmatch(r"[0-9]+", cores):
            batch_cmd.extend(["-np", cores])

        log_chunks.append(f"[FlowChip COMSOL] batch: {' '.join(batch_cmd)}")
        batch_rc, batch_out, batch_err = _run_subprocess(
            batch_cmd,
            cwd=job_dir,
            env=safe_env,
            timeout=eff_timeout,
        )
        if batch_out:
            log_chunks.append(batch_out)
        if batch_err:
            log_chunks.append(batch_err)
        if batch_log.is_file():
            log_chunks.append("--- comsol_batch.log ---\n" + batch_log.read_text("utf-8", errors="replace"))
        if batch_rc != 0:
            tail = "\n".join("\n".join(log_chunks).splitlines()[-25:])
            raise RuntimeError(f"comsolbatch failed (exit={batch_rc}):\n{tail}")
    except subprocess.TimeoutExpired:
        log_chunks.append(f"[FlowChip COMSOL] timed out after {eff_timeout}s; terminated process tree.")
        if batch_log.is_file():
            log_chunks.append("--- comsol_batch.log ---\n" + batch_log.read_text("utf-8", errors="replace"))
        raise
    finally:
        solver_log.write_text("\n".join(log_chunks).strip() + "\n", encoding="utf-8")

    result_path = job_dir / "result.json"
    if not result_path.is_file():
        combined_log = "\n".join(log_chunks)
        parsed = _extract_result_from_log(combined_log)
        if parsed is None:
            tail = "\n".join(combined_log.splitlines()[-20:])
            raise RuntimeError(f"COMSOL finished without emitting FLOWCHIP_RESULT_JSON:\n{tail}")
        _write_result_and_csv(job_dir, parsed)

    result = json.loads(result_path.read_text("utf-8"))
    validate_solver_result(result, template_version)

    for fname in REQUIRED_RESULT_FILES:
        fpath = job_dir / fname
        if not fpath.is_file() or fpath.stat().st_size == 0:
            raise RuntimeError(f"Missing or empty COMSOL output artifact: {fname}")

    try:
        build_sim_field_3d(job_dir, parameters)
    except Exception as exc:
        LOG.warning("Optional 3D simulation field export skipped: %s", exc)

    return result


def _parse_comsol_sectionwise(text: str) -> dict[str, Any]:
    """Parse COMSOL sectionwise text export (% Coordinates, % Elements, % Data)."""
    coords: list[tuple[float, float, float]] = []
    elements: list[list[int]] = []
    data_cols: list[list[float]] = []
    section: str | None = None
    cur_data: list[float] | None = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("%"):
            header = line[1:].strip().lower()
            if header.startswith("coordinates"):
                section = "coords"
                cur_data = None
            elif header.startswith("elements"):
                section = "elements"
                cur_data = None
            elif header.startswith("data"):
                section = "data"
                cur_data = []
                data_cols.append(cur_data)
            continue

        parts = line.split()
        if section == "coords":
            if len(parts) >= 3:
                coords.append((float(parts[0]), float(parts[1]), float(parts[2])))
            elif len(parts) == 2:
                coords.append((float(parts[0]), float(parts[1]), 0.0))
        elif section == "elements":
            idxs = [int(p) - 1 for p in parts]
            if len(idxs) >= 2:
                elements.append(idxs)
        elif section == "data" and cur_data is not None:
            for p in parts:
                try:
                    val = float(p)
                    cur_data.append(val if math.isfinite(val) else 0.0)
                except ValueError:
                    cur_data.append(0.0)

    return {"coords": coords, "elements": elements, "data": data_cols}


def _chain_line_segments(
    coords: list[tuple[float, float, float]],
    segments: list[list[int]],
    values: list[float],
    default_z: float,
    max_lines: int = 40,
    max_points_per_line: int = 120,
) -> list[list[list[float]]]:
    """Chain unordered 2-node line segments into ordered 3D streamlines [[x, y, z, vel], ...]."""
    if not coords or not segments:
        return []
    n_coords = len(coords)
    adj: dict[int, list[int]] = {}
    edges: list[tuple[int, int]] = []
    for seg in segments:
        if len(seg) < 2:
            continue
        a, b = seg[0], seg[1]
        if 0 <= a < n_coords and 0 <= b < n_coords and a != b:
            edges.append((a, b))
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)

    visited_edges: set[tuple[int, int]] = set()
    polylines: list[list[int]] = []

    def edge_key(u: int, v: int) -> tuple[int, int]:
        return (u, v) if u < v else (v, u)

    # Start from degree-1 endpoints first, then any remaining cycles.
    starts = [node for node, nbrs in adj.items() if len(nbrs) == 1]
    starts.extend(node for node in adj if len(adj[node]) != 1)

    for start in starts:
        for nxt in adj.get(start, ()):
            ek = edge_key(start, nxt)
            if ek in visited_edges:
                continue
            visited_edges.add(ek)
            chain = [start, nxt]
            curr = nxt
            while True:
                found = False
                for cand in adj.get(curr, ()):
                    ck = edge_key(curr, cand)
                    if ck not in visited_edges:
                        visited_edges.add(ck)
                        chain.append(cand)
                        curr = cand
                        found = True
                        break
                if not found:
                    break
            if len(chain) >= 2:
                polylines.append(chain)

    polylines.sort(key=len, reverse=True)
    result: list[list[list[float]]] = []
    for chain in polylines[:max_lines]:
        if len(chain) > max_points_per_line:
            step = (len(chain) - 1) / (max_points_per_line - 1)
            chain = [chain[round(i * step)] for i in range(max_points_per_line)]
        pts: list[list[float]] = []
        for idx in chain:
            x, y, z = coords[idx]
            zv = z if z != 0.0 else default_z
            vel = values[idx] if idx < len(values) else 0.0
            pts.append([round(x, 2), round(y, 2), round(zv, 2), round(vel, 6)])
        result.append(pts)
    return result


def build_sim_field_3d(job_dir: Path, parameters: dict[str, Any]) -> Path | None:
    """Convert raw COMSOL sectionwise exports into compact sim_field_3d.json."""
    field_path = job_dir / "field_raw.txt"
    stream_path = job_dir / "streamlines_raw.txt"
    if not field_path.is_file() and not stream_path.is_file():
        return None

    sim_cfg = parameters.get("simulation") or {}
    dimension = "3D" if str(sim_cfg.get("dimension", "2D")).upper() == "3D" else "2D"
    geom = parameters.get("geometry") or {}
    channel_height_um = float(geom.get("channel_height") or 50.0)
    mid_z = channel_height_um * 0.5

    positions: list[float] = []
    indices: list[int] = []
    velocity: list[float] = []
    pressure: list[float] = []
    min_xyz = [float("inf"), float("inf"), float("inf")]
    max_xyz = [float("-inf"), float("-inf"), float("-inf")]

    if field_path.is_file():
        parsed = _parse_comsol_sectionwise(field_path.read_text("utf-8", errors="replace"))
        coords = parsed["coords"]
        elems = parsed["elements"]
        vel_col = parsed["data"][0] if len(parsed["data"]) >= 1 else []
        pres_col = parsed["data"][1] if len(parsed["data"]) >= 2 else []
        n_verts = len(coords)

        for i, (x, y, z) in enumerate(coords):
            zv = z if (dimension == "3D" and z != 0.0) else mid_z
            positions.extend((round(x, 2), round(y, 2), round(zv, 2)))
            if x < min_xyz[0]: min_xyz[0] = x
            if y < min_xyz[1]: min_xyz[1] = y
            if zv < min_xyz[2]: min_xyz[2] = zv
            if x > max_xyz[0]: max_xyz[0] = x
            if y > max_xyz[1]: max_xyz[1] = y
            if zv > max_xyz[2]: max_xyz[2] = zv
            velocity.append(round(vel_col[i], 6) if i < len(vel_col) else 0.0)
            pressure.append(round(pres_col[i], 4) if i < len(pres_col) else 0.0)

        for el in elems:
            if len(el) == 3 and all(0 <= v < n_verts for v in el):
                indices.extend(el)
            elif len(el) == 4 and all(0 <= v < n_verts for v in el):
                indices.extend((el[0], el[1], el[2], el[0], el[2], el[3]))

    streamlines: list[list[list[float]]] = []
    if stream_path.is_file():
        raw_s = stream_path.read_text("utf-8", errors="replace")
        parsed_s = _parse_comsol_sectionwise(raw_s)
        if parsed_s["elements"]:
            vel_s = parsed_s["data"][0] if parsed_s["data"] else []
            streamlines = _chain_line_segments(
                parsed_s["coords"], parsed_s["elements"], vel_s, default_z=mid_z
            )
        else:
            # Fallback for COMSOL Plot tabular text export (split on blank lines OR large spatial jumps)
            span_max = max(
                (max_xyz[0] - min_xyz[0]) if math.isfinite(min_xyz[0]) else 1000.0,
                (max_xyz[1] - min_xyz[1]) if math.isfinite(min_xyz[1]) else 1000.0,
                200.0,
            )
            max_jump_sq = max(span_max * 0.035, channel_height_um * 2.5, 140.0) ** 2
            cur_line: list[list[float]] = []

            def flush_line() -> None:
                nonlocal cur_line
                if len(cur_line) >= 3:
                    if len(cur_line) > 100:
                        step = (len(cur_line) - 1) / 99.0
                        cur_line = [cur_line[round(i * step)] for i in range(100)]
                    streamlines.append(cur_line)
                cur_line = []

            for raw_line in raw_s.splitlines():
                s = raw_line.strip()
                if not s or s.startswith("%"):
                    flush_line()
                    continue
                parts = s.split()
                try:
                    nums = [float(p) for p in parts]
                except ValueError:
                    continue
                if len(nums) >= 4 and dimension == "3D":
                    pt = [round(nums[0], 2), round(nums[1], 2), round(nums[2], 2), round(nums[3], 6)]
                elif len(nums) >= 3:
                    vel_val = nums[2] if dimension == "2D" else (nums[3] if len(nums) >= 4 else 0.0)
                    z_val = mid_z if dimension == "2D" else nums[2]
                    pt = [round(nums[0], 2), round(nums[1], 2), round(z_val, 2), round(vel_val, 6)]
                else:
                    continue
                if cur_line:
                    prev = cur_line[-1]
                    dx = pt[0] - prev[0]
                    dy = pt[1] - prev[1]
                    dz = pt[2] - prev[2]
                    if dx * dx + dy * dy + dz * dz > max_jump_sq:
                        flush_line()
                cur_line.append(pt)
            flush_line()
            streamlines = streamlines[:48]
        for line in streamlines:
            for pt in line:
                if pt[0] < min_xyz[0]: min_xyz[0] = pt[0]
                if pt[1] < min_xyz[1]: min_xyz[1] = pt[1]
                if pt[2] < min_xyz[2]: min_xyz[2] = pt[2]
                if pt[0] > max_xyz[0]: max_xyz[0] = pt[0]
                if pt[1] > max_xyz[1]: max_xyz[1] = pt[1]
                if pt[2] > max_xyz[2]: max_xyz[2] = pt[2]

    for tmp in (field_path, stream_path):
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass

    if not positions and not streamlines:
        return None

    if not math.isfinite(min_xyz[0]):
        min_xyz = [0.0, 0.0, 0.0]
        max_xyz = [1000.0, 1000.0, channel_height_um]

    all_vels = velocity or [pt[3] for line in streamlines for pt in line] or [0.0]
    vel_range = [min(all_vels), max(all_vels)]
    pres_range = [min(pressure), max(pressure)] if pressure else [0.0, 0.0]

    payload = {
        "version": 1,
        "dimension": dimension,
        "unit": "um",
        "channel_height_um": round(channel_height_um, 2),
        "bounds_um": {
            "min": [round(v, 2) for v in min_xyz],
            "max": [round(v, 2) for v in max_xyz],
        },
        "velocity_range_m_s": [round(vel_range[0], 6), round(vel_range[1], 6)],
        "pressure_range_pa": [round(pres_range[0], 4), round(pres_range[1], 4)],
        "mesh": {
            "positions": positions,
            "indices": indices,
            "velocity": velocity,
            "pressure": pressure,
        },
        "streamlines": streamlines,
    }
    out_path = job_dir / "sim_field_3d.json"
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return out_path


def _extract_result_from_log(log_text: str) -> dict[str, Any] | None:
    prefix = "FLOWCHIP_RESULT_JSON:"
    for line in reversed(log_text.splitlines()):
        idx = line.find(prefix)
        if idx != -1:
            raw = line[idx + len(prefix):].strip()
            return json.loads(raw)
    return None


def _write_result_and_csv(job_dir: Path, result: dict[str, Any]) -> None:
    (job_dir / "result.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    m = result.get("metrics") or {}
    rows = [
        ("pressure_drop_pa", m.get("pressure_drop_pa"), "Pa"),
        ("max_velocity_m_s", m.get("max_velocity_m_s"), "m/s"),
        ("mass_balance_error_fraction", m.get("mass_balance_error_fraction"), "1"),
        ("mesh_refinement_delta_fraction", m.get("mesh_refinement_delta_fraction"), "1"),
        ("inlet_flow_m3_s", m.get("inlet_flow_m3_s"), "m^3/s"),
        ("outlet_flow_m3_s", m.get("outlet_flow_m3_s"), "m^3/s"),
        ("inlet_avg_pressure_pa", m.get("inlet_avg_pressure_pa"), "Pa"),
        ("outlet_avg_pressure_pa", m.get("outlet_avg_pressure_pa"), "Pa"),
    ]
    csv_lines = ["metric,value,unit"]
    for name, val, unit in rows:
        if val is not None:
            csv_lines.append(f"{name},{val:.10g},{unit}")
    (job_dir / "metrics.csv").write_text("\n".join(csv_lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 2:
        print("Usage: python -m engineering.comsol_solver <job_dir> [template_version]", file=sys.stderr)
        sys.exit(2)
    target_dir = Path(sys.argv[1])
    tpl = sys.argv[2] if len(sys.argv) >= 3 else DEFAULT_TEMPLATE_VERSION
    res = run_comsol_job_dir(target_dir, tpl)
    print(json.dumps(res, ensure_ascii=False, indent=2))