"""Run-local CAD edits. Checkpoints are data, never executed without regular CAD validation."""
import ast
import json
from typing import Any, Literal

from backend import agent
from backend.llm_client import tool
from backend.storage import db, encode


@tool
def cad_workspace(action: Literal["create", "read", "append", "patch", "validate", "inspect",
                                 "save", "restore", "finalize"],
                  code: str = "", search: str = "", height: float | None = None,
                  fillet_radius_um: float | None = None,
                  summary: str = "", offset: int = 0,
                  key_params: dict[str, str | int | float] | None = None) -> str:
    """Incremental CAD. create defines build(chip) with height in um, optional fillet_radius_um (0=sharp, null=adaptive), summary, and optional key_params.
    append adds indented code. patch replaces one exact search with code. read returns a page
    at character offset. validate/inspect checks geometry. save validates a checkpoint.
    restore reverts to last validated script. finalize validates and submits for review (accepts key_params)."""
    return action


def _auto_extract_key_params(script_code: str, spec: dict[str, Any] | None, existing: dict[str, Any] | None) -> dict[str, str] | None:
    if isinstance(existing, dict) and existing:
        items = [(str(k).strip(), str(v).strip()) for k, v in existing.items() if str(k).strip() and v is not None and str(v).strip()]
        return dict(items[:20]) or None
    # Scripts using `chip.param(...)` expose structured editable param_defs as the single source of truth.
    if script_code and ".param(" in script_code:
        return None
    extracted: dict[str, str] = {}
    dims = (spec or {}).get("dimensions_um")
    if isinstance(dims, dict):
        for k, v in dims.items():
            if len(extracted) >= 20:
                break
            ks = str(k).strip()
            if ks and v is not None and str(v).strip():
                extracted[ks] = f"{v} μm" if isinstance(v, (int, float)) else str(v).strip()
    if len(extracted) < 10 and script_code:
        _SKIP = {"i", "j", "k", "n", "x", "y", "z", "p", "q", "r", "dx", "dy", "cx", "cy", "x0", "y0", "x1", "y1", "s"}
        try:
            tree = ast.parse(script_code)
            for node in ast.walk(tree):
                if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                    name = node.targets[0].id
                    if name.startswith("_") or name.lower() in _SKIP or len(name) < 3:
                        continue
                    val = node.value
                    if isinstance(val, ast.Constant) and isinstance(val.value, (int, float)) and not isinstance(val.value, bool):
                        if name not in extracted and len(extracted) < 12:
                            extracted[name] = str(val.value)
        except SyntaxError:
            pass
    return extracted or None


def load_checkpoint(run_id):
    with db() as conn:
        row = conn.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
        if not row:
            return
        raw = row["checkpoint_state"]
        if not raw and row["message"].strip() == "继续草稿":
            previous = conn.execute("""
                SELECT checkpoint_state, status, parent_id, version_id FROM runs
                WHERE project_id=? AND thread_id=? AND rowid < (SELECT rowid FROM runs WHERE id=?)
                ORDER BY rowid DESC LIMIT 1
            """, (row["project_id"], row["thread_id"], run_id)).fetchone()
            if previous and not previous["version_id"] and previous["parent_id"] == row["parent_id"] and previous["status"] in {
                "failed", "needs_input", "cancelled"
            }:
                raw = previous["checkpoint_state"]
        if raw:
            data = json.loads(raw)
            if data.get("kind") == "cad-v1":
                return data


class Workspace:
    def __init__(self, run_id, saved=None):
        self.run_id = run_id
        data = saved or {}
        self.current = data.get("current")
        self.valid = data.get("valid")
        self.revision = data.get("revision", 0)
        self.issue = data.get("issue", "")
        self.history: list[dict] = list(data.get("history") or [])
        self.summary = None
        self.seen = {encode(self.current)} if self.current else set()

    def persist(self, state):
        checkpoint = dict(kind="cad-v1", spec=state["spec"], steps=state["spec_steps"],
                          request=state["message"], current=self.current, valid=self.valid,
                          revision=self.revision, issue=self.issue,
                          history=self.history[-8:],
                          cad_vision_notes=state.get("cad_vision_notes", ""),
                          dim_pool=state.get("dim_pool"))
        with db(write=True) as conn:
            conn.execute("""UPDATE runs SET checkpoint_state=? WHERE id=?
                            AND status IN ('parsing','engineering')""", (encode(checkpoint), self.run_id))

    def replace(self, script, *, restore=False):
        value = agent.CadScriptInput.model_validate(script).model_dump(mode="json")
        if value == self.current:
            return False
        signature = encode(value)
        if not restore and signature in self.seen:
            raise ValueError("检测到重复草稿。请换一种局部修改方式，或用 restore 回退到已验证版本。")
        self.seen.add(signature)
        self.current = value
        self.summary = None
        self.issue = ""
        self.revision += 1
        self.history.append({"revision": self.revision, "script": value})
        if len(self.history) > 8:
            self.history = self.history[-8:]
        return True

    def edit(self, args, spec):
        op = cad_workspace.get_input_schema().model_validate(args)
        if op.action == "create":
            kp = _auto_extract_key_params(op.code, spec, op.key_params)
            fillet = op.fillet_radius_um
            if fillet is None and spec.get("fillet_radius_um") is not None:
                sf = float(spec["fillet_radius_um"])
                fillet = 0.0 if sf <= 0 else sf
            return self.replace(dict(channel_height=op.height or spec.get("channel_height_um"),
                                     fillet_radius_um=fillet,
                                     script_code=op.code, script_summary=op.summary or "参数化草稿",
                                     key_params=kp))
        if op.action == "restore":
            if op.offset > 0:
                target_snap = next((h["script"] for h in self.history if h.get("revision") == op.offset), None)
                if not target_snap:
                    raise ValueError(f"未找到修订 #{op.offset} 快照")
                return self.replace(target_snap, restore=True)
            if not self.valid:
                raise ValueError("还没有通过校验的版本")
            return self.replace(self.valid, restore=True)
        if not self.current:
            raise ValueError("请先用 create 创建草稿")
        source = self.current["script_code"]
        if op.action == "read":
            start = max(0, op.offset)
            return f"{start}/{len(source)}\n" + source[start:start+1300]
        if op.action in ("append", "patch"):
            if op.action == "append":
                chunk = op.code or ""
                lines = chunk.splitlines()
                first_non_empty = next((ln for ln in lines if ln.strip()), "")
                if (
                    "def build(" in source
                    and first_non_empty
                    and not first_non_empty[0].isspace()
                    and not first_non_empty.startswith(("def ", "class ", "import ", "from ", "@"))
                ):
                    chunk = "\n".join(("    " + ln if ln.strip() else ln) for ln in lines)
                source += "\n" + chunk
            else:
                if not op.search or source.count(op.search) != 1:
                    raise ValueError("search 必须唯一匹配原文，请先 read 定位代码")
                source = source.replace(op.search, op.code, 1)
            kp = _auto_extract_key_params(source, spec, op.key_params or self.current.get("key_params"))
            updated_fillet = op.fillet_radius_um if op.fillet_radius_um is not None else self.current.get("fillet_radius_um")
            return self.replace(self.current | {"script_code": source, "key_params": kp,
                                                "channel_height": op.height or self.current["channel_height"],
                                                "fillet_radius_um": updated_fillet,
                                                "script_summary": op.summary or self.current["script_summary"]})
        if op.action == "finalize" and op.key_params:
            self.current = self.current | {"key_params": _auto_extract_key_params(self.current["script_code"], spec, op.key_params)}
        return None

    def validate(self, spec):
        if self.current and not self.current.get("key_params"):
            kp = _auto_extract_key_params(self.current.get("script_code") or "", spec, None)
            if kp:
                self.current = self.current | {"key_params": kp}
        design, self.summary = agent.inspect_cad_script({"script": self.current}, spec)
        self.valid = self.current
        self.issue = ""
        return design

    def _live_geometry_snapshot(self) -> str:
        """Return a compact measured Shapely summary even when lint has not passed yet."""
        if not self.current or not self.current.get("script_code"):
            return ""
        try:
            from engineering.cad import layout_full
            from backend.schema import Design
            d = Design.model_validate({
                "chip_type": "script",
                "geometry": {
                    "unit": "um",
                    "channel_height": self.current["channel_height"],
                    "fillet_radius_um": self.current.get("fillet_radius_um"),
                    "script_code": self.current["script_code"],
                    "script_summary": self.current.get("script_summary") or "draft",
                },
                "simulation": None,
            })
            shapes, ports, annotations = layout_full(d)
            fluid = [s for s in shapes if s.get("kind", "fluid") == "fluid"]
            holes = sum(len(s.get("holes") or []) for s in fluid)
            xs = [pt[0] for s in fluid for pt in (s.get("exterior") or [])]
            ys = [pt[1] for s in fluid for pt in (s.get("exterior") or [])]
            bbox_txt = f"{round(max(xs)-min(xs))}×{round(max(ys)-min(ys))} μm" if xs and ys else "empty"
            port_descs = []
            for p in ports:
                desc = str(p.get("name") or "?")
                if p.get("lead_width_um") and p.get("lead_length_um"):
                    desc += f"(W{round(p['lead_width_um'])}×L{round(p['lead_length_um'])})"
                port_descs.append(desc)
            layers = sorted({str(s.get("layer") or "main") for s in shapes})
            return (
                f"[实测草稿几何: 流体域={len(fluid)}, bbox={bbox_txt}, 孔洞/微柱={holes}, "
                f"端口={port_descs}, 标注={len(annotations)}, 图层={layers}] "
            )
        except Exception:
            return ""

    def quick_check(self, spec) -> str:
        """Run fast inline validation after create/append/patch so the agent saves validate turns."""
        if not self.current:
            return ""
        try:
            self.validate(spec)
            s = self.summary or {}
            c_notches = int(s.get("corner_notch_count") or 0)
            v_notches = int(s.get("v_notch_count") or 0)
            slits = int(s.get("thin_wall_slit_count") or 0)
            if c_notches > 0 or v_notches > 0 or slits > 0:
                warns: list[str] = []
                if c_notches > 0:
                    warns.append(
                        f"检测到 {c_notches} 处 90° 外拐角阶梯缺口（示例 {s.get('corner_notches_sample', [])[:3]}），"
                        "请改用单条 chip.polyline_channel([p1,p2,p3], width=W, rounded=False) 消除缺口"
                    )
                if v_notches > 0:
                    warns.append(
                        f"检测到 {v_notches} 处斜接锐角 V 形尖刺凹口（示例 {s.get('v_notches_sample', [])[:3]}），"
                        "请改用正交等宽 polyline_channel 或在斜接节点加 cap='round' 封口"
                    )
                if slits > 0:
                    warns.append(
                        f"检测到 {slits} 处极薄 PDMS 窄缝壁（厚度<16 μm，示例 {s.get('thin_wall_slits_sample', [])[:3]}），"
                        "相邻分级立柱中心距必须大于 (w1+w2)/2 + 40 μm，请增大分级步长或直接调用 bifurcation_tree"
                    )
                return f"基础连通通过，但检测到几何缺口/薄壁告警（建议先 patch 修复再 finalize）：{'；'.join(warns)} | 摘要: {encode(self.summary)}"
            return f"自动校验通过（可直接 finalize）: {encode(self.summary)}"
        except (ValueError, TypeError, SyntaxError, TimeoutError) as exc:
            hint = agent._format_constraint_hint(exc)[:600]
            self.issue = hint[:500]
            snap = self._live_geometry_snapshot()
            return f"{snap}即时校验提示（可继续 append 补全或 patch 修正）: {hint}"
