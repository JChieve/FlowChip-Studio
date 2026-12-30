"""Run a packaged team round against a loopback fixture, without real model credentials."""
import json
import os
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from backend import llm
from backend.storage import db, encode, init, now, uid


class Provider(BaseHTTPRequestHandler):
    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        tools = {t["function"]["name"] for t in request.get("tools") or []}
        if not tools:
            data = encode({"id": uid(), "object": "chat.completion", "model": "fixture", "choices": [
                {"index": 0, "finish_reason": "stop", "message": {
                    "role": "assistant", "content": encode({"status": "pass", "watch_notes": ""})}}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if "submit_design_spec" in tools:
            name, args = "submit_design_spec", {"summary_steps": "T", "spec": {"chip_summary": "T"}}
        elif "propose_cad_script" in tools:
            name, args = "propose_cad_script", {"script": {
                "channel_height": 50,
                "script_summary": "Smoke straight chip",
                "script_code": (
                    "def build(chip):\n"
                    "    chip.set_height(50)\n"
                    "    w1 = chip.well(500, center=(0, 0))\n"
                    "    w2 = chip.well(500, center=(1500, 0))\n"
                    "    chip.channel(w1, w2, width=100)\n"
                    "    chip.mark_inlet('inlet_1', w1)\n"
                    "    chip.mark_outlet('outlet_1', w2)\n"
                ),
            }}
        elif "cad_workspace" in tools:
            has_draft = any(
                m.get("role") == "tool" and "已创建草稿" in str(m.get("content") or "")
                for m in request.get("messages") or []
            )
            if has_draft:
                name, args = "cad_workspace", {"action": "finalize"}
            else:
                name, args = "cad_workspace", {
                    "action": "create",
                    "height": 50,
                    "summary": "Smoke straight chip",
                    "code": (
                        "def build(chip):\n"
                        "    chip.set_height(50)\n"
                        "    w1 = chip.well(500, center=(0, 0))\n"
                        "    w2 = chip.well(500, center=(1500, 0))\n"
                        "    chip.channel(w1, w2, width=100)\n"
                        "    chip.mark_inlet('inlet_1', w1)\n"
                        "    chip.mark_outlet('outlet_1', w2)\n"
                    ),
                }
        elif "propose_design" in tools:
            name, args = "propose_design", {"design": {"chip_type": "T_junction", "geometry": {
                "unit": "um", "continuous_channel_width": 100, "continuous_channel_length": 1500,
                "dispersed_channel_width": 120, "dispersed_channel_length": 800,
                "outlet_width": 150, "outlet_length": 2500, "channel_height": 50,
            }}}
        elif tools == {"submit_review"}:
            name, args = "submit_review", {"target": "pass"}
        else:
            self.send_error(400)
            return
        call = {"id": uid(), "type": "function", "function": {"name": name, "arguments": encode(args)}}
        data = encode({"id": uid(), "object": "chat.completion", "model": "fixture", "choices": [
            {"index": 0, "finish_reason": "tool_calls", "message": {
                "role": "assistant", "content": None, "tool_calls": [call]}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main():
    onedir_exe = Path("dist/FlowChipStudio/FlowChipStudio.exe")
    exe = (onedir_exe if onedir_exe.is_file() else Path("dist/FlowChipStudio.exe")).resolve(strict=True)
    with tempfile.TemporaryDirectory() as directory, ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server:
        os.environ.update(FLOWCHIP_DATA=directory, FLOWCHIP_LOG_DIR=directory, FLOWCHIP_LLM_KEY="fixture",
                          FLOWCHIP_LLM_MODEL="fixture", FLOWCHIP_LLM_PROVIDER="custom",
                          FLOWCHIP_LLM_BASE_URL=f"http://127.0.0.1:{server.server_port}/v1",
                          NO_PROXY="127.0.0.1", LANGSMITH_TRACING="false", LANGCHAIN_TRACING_V2="false")
        init()
        run, project = uid(), uid()
        with db(write=True) as conn:
            conn.execute("INSERT INTO projects VALUES(?,?,?,?)", (project, "fixture", "Smoke", now()))
            conn.execute("""INSERT INTO runs(id,project_id,thread_id,message,status,created_at)
                            VALUES(?,?,?,'T','parsing',?)""", (run, project, run, now()))
            conn.execute("INSERT INTO agent_settings VALUES(?,?,?)", (run, "standard", llm.encrypt({})))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            subprocess.run([exe, "--internal-worker", "--exec-run", run], check=True, timeout=120)
        finally:
            server.shutdown()
        with db() as conn:
            row = conn.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
            assert row["status"] == "awaiting_confirmation", (row["status"], row["error"], row["answer"])
            assert len(json.loads(row["pending"])["preview"]["ports"]) >= 2
            assert not conn.execute("SELECT 1 FROM jobs").fetchone()
            roles = {r[0] for r in conn.execute("SELECT role FROM agent_tasks WHERE state='completed'")}
            assert {"main", "cad", "cad_vision"}.issubset(roles), roles
        print("Packaged Pi standard pipeline OK")


if __name__ == "__main__":
    main()
