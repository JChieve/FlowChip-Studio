"""COMSOL Multiphysics laminar-flow solver engine for FlowChip Studio.

Auto-detects a local COMSOL installation, generates a self-contained COMSOL Java
model from FlowChip CAD outputs (parameters.json, ports.json, preview.json /
geometry.dxf), compiles it via `comsolcompile`, and executes it headlessly via
`comsolbatch`.
"""
from __future__ import annotations

import json
import math
import os
import platform
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import ezdxf

DEFAULT_TEMPLATE_VERSION = "comsol-laminar-v1"
REQUIRED_RESULT_FILES = (
    "result.json",
    "solver.log",
    "solution.mph",
    "metrics.csv",
    "velocity.png",
    "pressure.png",
    "streamlines.png",
)


@dataclass(frozen=True)
class ComsolInstallation:
    root: Path
    batch_exe: Path
    compile_exe: Path
    version: str


def _candidate_roots() -> list[Path]:
    candidates: list[Path] = []
    env_root = os.getenv("FLOWCHIP_COMSOL_ROOT", "").strip()
    if env_root:
        candidates.append(Path(env_root))

    if platform.system() == "Windows":
        search_bases = [
            Path("D:/Software"),
            Path("C:/Program Files/COMSOL"),
            Path("D:/Program Files/COMSOL"),
            Path("C:/COMSOL"),
            Path("D:/COMSOL"),
            Path("E:/COMSOL"),
        ]
        for base in search_bases:
            if not base.is_dir():
                continue
            for child in sorted(base.iterdir(), reverse=True):
                if child.is_dir() and "comsol" in child.name.lower():
                    mp = child / "Multiphysics"
                    candidates.append(mp if mp.is_dir() else child)
    else:
        for base in (Path("/usr/local"), Path("/opt")):
            if not base.is_dir():
                continue
            for child in sorted(base.iterdir(), reverse=True):
                if child.is_dir() and "comsol" in child.name.lower():
                    mp = child / "multiphysics"
                    candidates.append(mp if mp.is_dir() else child)
    return candidates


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


def detect_comsol() -> ComsolInstallation | None:
    """Detect local COMSOL installation from env vars, PATH, or standard install dirs."""
    batch_env = os.getenv("FLOWCHIP_COMSOL_BATCH", "").strip()
    compile_env = os.getenv("FLOWCHIP_COMSOL_COMPILE", "").strip()

    is_win = platform.system() == "Windows"
    batch_name = "comsolbatch.exe" if is_win else "comsolbatch"
    compile_name = "comsolcompile.exe" if is_win else "comsolcompile"

    if batch_env:
        batch_path = Path(batch_env)
        if batch_path.is_file():
            compile_path = Path(compile_env) if compile_env else batch_path.with_name(compile_name)
            if compile_path.is_file():
                root_dir = batch_path.parent.parent.parent if is_win else batch_path.parent.parent
                return ComsolInstallation(
                    root=root_dir,
                    batch_exe=batch_path,
                    compile_exe=compile_path,
                    version=_query_version(batch_path),
                )

    which_batch = shutil.which(batch_name)
    if which_batch:
        batch_path = Path(which_batch).resolve()
        compile_path = batch_path.with_name(compile_name)
        if compile_path.is_file():
            root_dir = batch_path.parent.parent.parent if is_win else batch_path.parent.parent
            return ComsolInstallation(
                root=root_dir,
                batch_exe=batch_path,
                compile_exe=compile_path,
                version=_query_version(batch_path),
            )

    bin_rel = Path("bin/win64") if is_win else Path("bin")
    for root_dir in _candidate_roots():
        batch_path = root_dir / bin_rel / batch_name
        compile_path = root_dir / bin_rel / compile_name
        if batch_path.is_file() and compile_path.is_file():
            return ComsolInstallation(
                root=root_dir,
                batch_exe=batch_path,
                compile_exe=compile_path,
                version=_query_version(batch_path),
            )
    return None


def _load_outline(job_dir: Path) -> list[tuple[float, float]]:
    preview_path = job_dir / "preview.json"
    if preview_path.is_file():
        data = json.loads(preview_path.read_text("utf-8"))
        pts = data.get("outline") or []
        if len(pts) >= 3:
            return [(float(p[0]), float(p[1])) for p in pts]

    dxf_path = job_dir / "geometry.dxf"
    if not dxf_path.is_file():
        raise ValueError("Neither preview.json nor geometry.dxf found in job directory")
    doc = ezdxf.readfile(str(dxf_path))
    msp = doc.modelspace()
    for entity in msp.query("LWPOLYLINE"):
        pts = [(float(p[0]), float(p[1])) for p in entity.get_points("xy")]
        if len(pts) >= 3:
            return pts
    raise ValueError("No closed LWPOLYLINE found in geometry.dxf")


def _java_escape_path(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/")


def _port_box_bounds(port: dict[str, Any], channel_height: float) -> dict[str, float]:
    """Compute a tight BoxSelection bounding box enclosing a single vertical port face."""
    cx, cy, _cz = [float(v) for v in port["center_um"]]
    nx, ny, _nz = [float(v) for v in port["normal"]]
    norm = math.hypot(nx, ny)
    if norm < 1e-12:
        raise ValueError(f"Invalid normal for port {port.get('name')}")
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
        "width": width,
        "area_m2": area * 1e-12,
    }


def generate_java_source(
    *,
    job_dir: Path,
    parameters: dict[str, Any],
    ports: list[dict[str, Any]],
    outline: list[tuple[float, float]],
    template_version: str,
    solver_version: str,
    mesh_level: int = 6,
    enable_mesh_check: bool = True,
) -> str:
    """Generate a self-contained COMSOL Java class (`FlowChipSim.java`)."""
    geom = parameters["geometry"]
    sim = parameters["simulation"]
    if not sim:
        raise ValueError("Design parameters do not contain simulation settings")

    channel_height = float(geom["channel_height"])
    density = float(sim["density_kg_m3"])
    viscosity = float(sim["dynamic_viscosity_pa_s"])
    inlet_flows_ul_min = [float(v) for v in sim["inlet_flow_ul_min"]]
    outlet_pressure = float(sim["outlet_pressure_pa"])

    inlet_ports = [p for p in ports if str(p.get("name", "")).startswith("inlet")]
    outlet_ports = [p for p in ports if str(p.get("name", "")) == "outlet"]
    if not inlet_ports or not outlet_ports:
        raise ValueError("ports.json must define at least one inlet and one outlet port")
    if len(inlet_ports) != len(inlet_flows_ul_min):
        raise ValueError(
            f"Mismatch between inlet ports ({len(inlet_ports)}) and inlet_flow_ul_min ({len(inlet_flows_ul_min)})"
        )

    # Deduplicate closing vertex if identical to first vertex
    clean_pts = list(outline)
    if len(clean_pts) > 3 and math.hypot(
        clean_pts[0][0] - clean_pts[-1][0], clean_pts[0][1] - clean_pts[-1][1]
    ) < 1e-9:
        clean_pts = clean_pts[:-1]

    coords_rows = ",\n".join(
        f'      {{"{x:.6f}", "{y:.6f}"}}' for x, y in clean_pts
    )

    selection_blocks: list[str] = []
    physics_inlet_blocks: list[str] = []
    eval_inlet_blocks: list[str] = []
    inlet_sel_names: list[str] = []

    for idx, (port, flow_ul_min) in enumerate(zip(inlet_ports, inlet_flows_ul_min, strict=True), start=1):
        sel_name = f"sel_inlet_{idx}"
        inlet_sel_names.append(sel_name)
        box = _port_box_bounds(port, channel_height)
        flow_m3_s = flow_ul_min * 1e-9 / 60.0
        mean_vel_m_s = flow_m3_s / max(box["area_m2"], 1e-18)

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
      throw new RuntimeException("Failed to select boundary for {port['name']}");
    }}""")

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

    outlet_port = outlet_ports[0]
    out_box = _port_box_bounds(outlet_port, channel_height)
    selection_blocks.append(f"""
    model.component("comp1").selection().create("sel_outlet", "Box");
    model.component("comp1").selection("sel_outlet").set("entitydim", 2);
    model.component("comp1").selection("sel_outlet").set("condition", "inside");
    model.component("comp1").selection("sel_outlet").set("xmin", {out_box["xmin"]:.6f});
    model.component("comp1").selection("sel_outlet").set("xmax", {out_box["xmax"]:.6f});
    model.component("comp1").selection("sel_outlet").set("ymin", {out_box["ymin"]:.6f});
    model.component("comp1").selection("sel_outlet").set("ymax", {out_box["ymax"]:.6f});
    model.component("comp1").selection("sel_outlet").set("zmin", {out_box["zmin"]:.6f});
    model.component("comp1").selection("sel_outlet").set("zmax", {out_box["zmax"]:.6f});
    if (model.component("comp1").selection("sel_outlet").entities().length == 0) {{
      throw new RuntimeException("Failed to select boundary for outlet");
    }}""")

    inlet_sel_array = ", ".join(f'"{name}"' for name in inlet_sel_names)
    inlet_count = len(inlet_ports)

    out_dir_java = _java_escape_path(job_dir)
    safe_template = template_version.replace("\\", "\\\\").replace('"', '\\"')
    safe_solver_ver = solver_version.replace("\\", "\\\\").replace('"', '\\"')
    fine_mesh_level = max(1, mesh_level - 1)
    mesh_check_flag = "true" if enable_mesh_check else "false"
    mid_z = channel_height / 2.0

    return f"""import com.comsol.model.*;
import com.comsol.model.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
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

  private static double[] evaluateMetrics(Model model, int inletCount) {{
    double maxU = evalScalar(model, "max_u");
    double pOut = evalScalar(model, "av_p_out");
    double qOut = evalScalar(model, "q_out");
    double maxPIn = Double.NEGATIVE_INFINITY;
    double qInTotal = 0.0;
    for (int i = 1; i <= inletCount; i++) {{
      double pIn = evalScalar(model, "av_p_in_" + i);
      double qIn = evalScalar(model, "q_in_" + i);
      if (pIn > maxPIn) {{
        maxPIn = pIn;
      }}
      qInTotal += qIn;
    }}
    double dp = maxPIn - pOut;
    double massErr = Math.abs(qInTotal - qOut) / Math.max(Math.abs(qInTotal), 1e-18);
    return new double[]{{dp, maxU, massErr, qInTotal, qOut, maxPIn, pOut}};
  }}

  public static Model run() {{
    String outDir = "{out_dir_java}";

    Model model = ModelUtil.create("Model");
    model.component().create("comp1", true);
    model.component("comp1").geom().create("geom1", 3);
    model.component("comp1").geom("geom1").lengthUnit("um");

    model.component("comp1").geom("geom1").create("wp1", "WorkPlane");
    model.component("comp1").geom("geom1").feature("wp1").set("unite", true);
    model.component("comp1").geom("geom1").feature("wp1").geom().create("pol1", "Polygon");
    model.component("comp1").geom("geom1").feature("wp1").geom().feature("pol1").set("source", "table");
    model.component("comp1").geom("geom1").feature("wp1").geom().feature("pol1").set("type", "solid");
    String[][] coords = new String[][]{{
{coords_rows}
    }};
    model.component("comp1").geom("geom1").feature("wp1").geom().feature("pol1").set("table", coords);

    model.component("comp1").geom("geom1").create("ext1", "Extrude");
    model.component("comp1").geom("geom1").feature("ext1").set("distance", new String[]{{"{channel_height:.6f}"}});
    model.component("comp1").geom("geom1").feature("ext1").selection("input").set(new String[]{{"wp1"}});
    model.component("comp1").geom("geom1").run();

    // Port boundary selections
{"".join(selection_blocks)}

    model.component("comp1").selection().create("sel_all_inlets", "Union");
    model.component("comp1").selection("sel_all_inlets").set("entitydim", 2);
    model.component("comp1").selection("sel_all_inlets").set("input", new String[]{{{inlet_sel_array}}});

    // Laminar flow physics
    model.component("comp1").physics().create("spf", "LaminarFlow", "geom1");
    model.component("comp1").physics("spf").feature("fp1").set("rho_mat", "userdef");
    model.component("comp1").physics("spf").feature("fp1").set("rho", "{density:.12g}");
    model.component("comp1").physics("spf").feature("fp1").set("mu_mat", "userdef");
    model.component("comp1").physics("spf").feature("fp1").set("mu", "{viscosity:.12g}");
{"".join(physics_inlet_blocks)}

    model.component("comp1").physics("spf").create("out1", "OutletBoundary", 2);
    model.component("comp1").physics("spf").feature("out1").selection().named("sel_outlet");
    model.component("comp1").physics("spf").feature("out1").set("p0", "{outlet_pressure:.12g}");

    // Base mesh and stationary study
    model.component("comp1").mesh().create("mesh1");
    model.component("comp1").mesh("mesh1").autoMeshSize({mesh_level});
    model.component("comp1").mesh("mesh1").run();

    model.study().create("std1");
    model.study("std1").create("stat", "Stationary");
    model.study("std1").run();

    // Numerical evaluators
    model.result().numerical().create("max_u", "MaxVolume");
    model.result().numerical("max_u").selection().all();
    model.result().numerical("max_u").set("expr", new String[]{{"spf.U"}});

    model.result().numerical().create("av_p_out", "AvSurface");
    model.result().numerical("av_p_out").selection().named("sel_outlet");
    model.result().numerical("av_p_out").set("expr", new String[]{{"p"}});

    model.result().numerical().create("q_out", "IntSurface");
    model.result().numerical("q_out").selection().named("sel_outlet");
    model.result().numerical("q_out").set("expr", new String[]{{"u*nx+v*ny+w*nz"}});
{"".join(eval_inlet_blocks)}

    double[] coarse = evaluateMetrics(model, {inlet_count});
    double[] finalMetrics = coarse;
    double meshDelta = 0.0;

    if ({mesh_check_flag}) {{
      model.component("comp1").mesh("mesh1").autoMeshSize({fine_mesh_level});
      model.component("comp1").mesh("mesh1").run();
      model.study("std1").run();
      double[] fine = evaluateMetrics(model, {inlet_count});
      meshDelta = Math.abs(fine[0] - coarse[0]) / Math.max(Math.abs(fine[0]), 1e-12);
      finalMetrics = fine;
    }}

    // Velocity mid-plane slice plot
    model.result().create("pg_vel", "PlotGroup3D");
    model.result("pg_vel").label("Velocity Magnitude (m/s)");
    model.result("pg_vel").create("slc1", "Slice");
    model.result("pg_vel").feature("slc1").set("expr", "spf.U");
    model.result("pg_vel").feature("slc1").set("quickplane", "xy");
    model.result("pg_vel").feature("slc1").set("quickzmethod", "number");
    model.result("pg_vel").feature("slc1").set("quickznumber", 1);
    model.result("pg_vel").run();

    model.result().export().create("img_vel", "Image3D");
    model.result().export("img_vel").set("plotgroup", "pg_vel");
    model.result().export("img_vel").set("imagetype", "png");
    model.result().export("img_vel").set("width", 1200);
    model.result().export("img_vel").set("height", 800);
    model.result().export("img_vel").set("pngfilename", outDir + "/velocity.png");
    model.result().export("img_vel").run();

    // Pressure mid-plane slice plot
    model.result().create("pg_pres", "PlotGroup3D");
    model.result("pg_pres").label("Pressure (Pa)");
    model.result("pg_pres").create("slc1", "Slice");
    model.result("pg_pres").feature("slc1").set("expr", "p");
    model.result("pg_pres").feature("slc1").set("quickplane", "xy");
    model.result("pg_pres").feature("slc1").set("quickzmethod", "number");
    model.result("pg_pres").feature("slc1").set("quickznumber", 1);
    model.result("pg_pres").run();

    model.result().export().create("img_pres", "Image3D");
    model.result().export("img_pres").set("plotgroup", "pg_pres");
    model.result().export("img_pres").set("imagetype", "png");
    model.result().export("img_pres").set("width", 1200);
    model.result().export("img_pres").set("height", 800);
    model.result().export("img_pres").set("pngfilename", outDir + "/pressure.png");
    model.result().export("img_pres").run();

    // Streamlines plot
    model.result().create("pg_str", "PlotGroup3D");
    model.result("pg_str").label("Velocity Streamlines");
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

    // Save MPH model
    try {{
      model.save(outDir + "/solution.mph");
    }} catch (IOException e) {{
      throw new RuntimeException("Failed to save solution.mph", e);
    }}

    // Emit metrics JSON to stdout (respects COMSOL Java sandbox without direct Files.writeString)
    double dp = finalMetrics[0];
    double maxU = finalMetrics[1];
    double massErr = finalMetrics[2];
    double qIn = finalMetrics[3];
    double qOut = finalMetrics[4];
    double pIn = finalMetrics[5];
    double pOut = finalMetrics[6];

    String jsonLine = String.format(
        Locale.US,
        "{{\\"converged\\":true,\\"template_version\\":\\"{safe_template}\\",\\"solver_version\\":\\"{safe_solver_ver}\\",\\"metrics\\":{{\\"pressure_drop_pa\\":%.10g,\\"max_velocity_m_s\\":%.10g,\\"mass_balance_error_fraction\\":%.10g,\\"mesh_refinement_delta_fraction\\":%.10g,\\"inlet_flow_m3_s\\":%.10g,\\"outlet_flow_m3_s\\":%.10g,\\"inlet_avg_pressure_pa\\":%.10g,\\"outlet_avg_pressure_pa\\":%.10g}}}}",
        dp, maxU, massErr, meshDelta, qIn, qOut, pIn, pOut
    );
    System.out.println("FLOWCHIP_RESULT_JSON:" + jsonLine);

    return model;
  }}

  public static void main(String[] args) {{
    run();
  }}
}}
"""


def validate_solver_result(result: dict[str, Any], template_version: str) -> dict[str, Any]:
    """Validate result.json against FlowChip worker acceptance thresholds."""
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
        or not 0 <= metrics["mass_balance_error_fraction"] <= 0.01
        or not 0 <= metrics["mesh_refinement_delta_fraction"] <= 0.05
        or metrics["max_velocity_m_s"] <= 0
    ):
        raise ValueError(f"Solver validation failed: {result}")
    return result


def run_comsol_job_dir(
    job_dir: Path,
    template_version: str = DEFAULT_TEMPLATE_VERSION,
    *,
    timeout: int | None = None,
    mesh_level: int | None = None,
    enable_mesh_check: bool | None = None,
) -> dict[str, Any]:
    """Compile and execute a COMSOL laminar-flow simulation inside `job_dir`."""
    install = detect_comsol()
    if install is None:
        raise RuntimeError(
            "Local COMSOL installation not found. Set FLOWCHIP_COMSOL_ROOT or FLOWCHIP_COMSOL_BATCH."
        )

    job_dir = job_dir.resolve()
    parameters = json.loads((job_dir / "parameters.json").read_text("utf-8"))
    ports_payload = json.loads((job_dir / "ports.json").read_text("utf-8"))
    ports = ports_payload["ports"] if isinstance(ports_payload, dict) else ports_payload
    outline = _load_outline(job_dir)

    eff_mesh = mesh_level if mesh_level is not None else int(os.getenv("FLOWCHIP_COMSOL_MESH_LEVEL", "6"))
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
        outline=outline,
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

    # Strip sensitive env vars before invoking COMSOL
    safe_env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("FLOWCHIP_") and k not in {"DASHSCOPE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"}
    }

    log_chunks: list[str] = [
        f"[FlowChip COMSOL] version={install.version}",
        f"[FlowChip COMSOL] root={install.root}",
        f"[FlowChip COMSOL] mesh_level={eff_mesh}, mesh_check={eff_mesh_check}",
    ]

    try:
        comp_cmd = [str(install.compile_exe), str(java_file)]
        log_chunks.append(f"[FlowChip COMSOL] compile: {' '.join(comp_cmd)}")
        comp = subprocess.run(
            comp_cmd,
            cwd=job_dir,
            env=safe_env,
            capture_output=True,
            text=True,
            timeout=min(180, eff_timeout),
            check=False,
        )
        if comp.stdout:
            log_chunks.append(comp.stdout)
        if comp.stderr:
            log_chunks.append(comp.stderr)
        if comp.returncode != 0 or not class_file.is_file():
            raise RuntimeError(f"comsolcompile failed (exit={comp.returncode})")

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
        batch = subprocess.run(
            batch_cmd,
            cwd=job_dir,
            env=safe_env,
            capture_output=True,
            text=True,
            timeout=eff_timeout,
            check=False,
        )
        if batch.stdout:
            log_chunks.append(batch.stdout)
        if batch.stderr:
            log_chunks.append(batch.stderr)
        if batch_log.is_file():
            log_chunks.append("--- comsol_batch.log ---\n" + batch_log.read_text("utf-8", errors="replace"))
        if batch.returncode != 0:
            raise RuntimeError(f"comsolbatch failed (exit={batch.returncode})")
    finally:
        solver_log.write_text("\n".join(log_chunks).strip() + "\n", encoding="utf-8")

    result_path = job_dir / "result.json"
    if not result_path.is_file():
        combined_log = "\n".join(log_chunks)
        parsed = _extract_result_from_log(combined_log)
        if parsed is None:
            raise RuntimeError("COMSOL finished without emitting FLOWCHIP_RESULT_JSON")
        _write_result_and_csv(job_dir, parsed)

    result = json.loads(result_path.read_text("utf-8"))
    validate_solver_result(result, template_version)

    for fname in REQUIRED_RESULT_FILES:
        fpath = job_dir / fname
        if not fpath.is_file() or fpath.stat().st_size == 0:
            raise RuntimeError(f"Missing or empty COMSOL output artifact: {fname}")

    return result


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
