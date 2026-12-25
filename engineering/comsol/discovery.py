"""Cross-platform COMSOL Multiphysics installation discovery."""
from __future__ import annotations

import ctypes
from dataclasses import dataclass
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
from typing import Iterable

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
    if "," in text and not Path(text).exists():
        text = text.split(",", 1)[0].strip().strip('"')

    p = Path(text)
    batch_name = "comsolbatch.exe" if is_win else "comsolbatch"
    bin_rel = Path("bin/win64") if is_win else Path("bin")

    candidates: list[Path] = []
    if p.is_file():
        if p.name.lower() == batch_name:
            return p.resolve()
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

    for env_key in ("FLOWCHIP_COMSOL_BATCH", "FLOWCHIP_COMSOL_ROOT"):
        val = os.getenv(env_key, "").strip()
        if val:
            batch_path = _normalize_batch_from_path(val, is_win=is_win)
            if batch_path:
                inst = _installation_from_batch(batch_path, is_win=is_win, compile_override=compile_env)
                if inst:
                    return inst

    for cmd_name in (batch_name, "comsol.exe" if is_win else "comsol"):
        which_hit = shutil.which(cmd_name)
        if which_hit:
            batch_path = _normalize_batch_from_path(which_hit, is_win=is_win)
            if batch_path:
                inst = _installation_from_batch(batch_path, is_win=is_win, compile_override=compile_env)
                if inst:
                    return inst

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
