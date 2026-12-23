"""Run-local CAD edits. Checkpoints are data, never executed without regular CAD validation."""
import json
from typing import Literal

from backend import agent
from backend.llm_client import tool
from backend.storage import db, encode


@tool
def cad_workspace(action: Literal["create", "read", "append", "patch", "validate", "inspect",
                                 "save", "restore", "finalize"],
                  code: str = "", search: str = "", height: float | None = None,
                  summary: str = "", offset: int = 0) -> str:
    """Incremental CAD. create defines build(chip) with height in um and summary.
    append adds indented code. patch replaces one exact search with code. read returns a page
    at character offset. validate/inspect checks geometry. save validates a checkpoint.
    restore reverts to last validated script. finalize validates and submits for review."""
    return action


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
        self.summary = None
        self.seen = {encode(self.current)} if self.current else set()

    def persist(self, state):
        checkpoint = dict(kind="cad-v1", spec=state["spec"], steps=state["spec_steps"],
                          request=state["message"], current=self.current, valid=self.valid,
                          revision=self.revision, issue=self.issue,
                          cad_vision_notes=state.get("cad_vision_notes", ""))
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
        return True

    def edit(self, args, spec):
        op = cad_workspace.get_input_schema().model_validate(args)
        if op.action == "create":
            return self.replace(dict(channel_height=op.height or spec.get("channel_height_um"),
                                     script_code=op.code, script_summary=op.summary or "参数化草稿"))
        if op.action == "restore":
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
            return self.replace(self.current | {"script_code": source, "key_params": None,
                                                "channel_height": op.height or self.current["channel_height"],
                                                "script_summary": op.summary or self.current["script_summary"]})
        return None

    def validate(self, spec):
        design, self.summary = agent.inspect_cad_script({"script": self.current}, spec)
        self.valid = self.current
        self.issue = ""
        return design

    def quick_check(self, spec) -> str:
        """Run fast inline validation after create/append/patch so the agent saves validate turns."""
        if not self.current:
            return ""
        try:
            self.validate(spec)
            return f"自动校验通过（可直接 finalize）: {encode(self.summary)}"
        except (ValueError, TypeError, SyntaxError, TimeoutError) as exc:
            hint = agent._format_constraint_hint(exc)[:600]
            self.issue = hint[:500]
            return f"即时校验提示（可继续 append 补全或 patch 修正）: {hint}"
