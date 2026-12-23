# FlowChip 后端

## Pi 多 Agent 运行时

后端使用 Node.js 24（最低 22.19）与 Python 3.12。源码环境在仓库根目录安装依赖并检查运行时，之后按下文启动 API 和 Worker。

```powershell
python -m pip install -r requirements.txt
npm.cmd ci --prefix agent
npm.cmd --prefix agent run check
python -m backend.local_launcher --check-agent
```

主 Agent 处理需求和澄清。Node 运行时依次创建独立的 Pi 实例，Python 负责指定下一个角色、校验工具参数和保管候选设计。通过 SSE 的 `agent.progress` 显示角色、阶段和尝试次数。

| 请求 | 处理路径 |
| --- | --- |
| 新建纯 CAD | 需求 → CAD → 几何与明确尺寸校验 → 用户确认 |
| 修改已有几何 | 需求 → CAD → 几何与明确尺寸校验 → 只读审查 → 用户确认 |
| 新建或修改并仿真 | 需求 → CAD → 几何校验 → 仿真配置 → 只读审查 → 用户确认 |
| 仅仿真 | 锁定父版本几何 → 仿真配置 → 只读审查 → 用户确认 |

仿真角色只能配置参数或追问。Python 根据当前草稿提取端口，校验流量和指定的物性参数，并核对几何摘要。审查角色只可调用 `submit_review`，返回通过、退回 CAD、退回仿真或请求澄清。确定性检查和模型审查共享一次跨角色返工机会。几何返工后重新提取端口并生成仿真配置。再次发现偏差或仅仿真时要求改图，均转为追问。只有用户确认后才创建工程作业。

Node 通过标准输入输出与 Worker 交换 JSONL。Python 保管模型凭证、调用模型并记录用量。单个实例的模型调用上限分别为主 Agent 4 次、CAD 5 次、仿真 4 次、审查 2 次。整轮 Pi 调度最多 16 次模型调用，标题与求解后解读另计。每次模型回复支持一个工具调用。Pi 异常不会自动切换到另一内核重放请求。

### 团队模式和角色选模

向 `POST /api/projects/{project_id}/agent-runs` 发送以下示例，按实际情况替换模型连接 ID。省略 `agent_models` 即可沿用本轮默认连接。

```json
{
  "message": "核对当前芯片并配置仿真",
  "agent_mode": "team",
  "agent_models": {
    "simulation": "11111111111111111111111111111111",
    "audit": "22222222222222222222222222222222"
  }
}
```

- 默认 `subagents` 模式按需委派，简单问答只调用主角色。显式 `team` 模式对候选方案并行启动 review 和 audit，两个只读实例独立核对同一快照。按角色汇总意见，同一目标最多退回一次，目标冲突或要求用户选择时进入 needs_input。求解成功后独立的 analysis 角色仅接收已确认参数和实际指标。分析不可用时保留已生成的工程产物。
- `GET /api/capabilities` 返回可用角色和模式。可按 main、cad、simulation、review、audit、analysis 指定当前用户的模型连接 ID，提交时加密保存配置快照。Worker 和 API 应共用数据目录。角色文件仅由部署方维护，客户端无法上传提示词或提升权限。
- `GET /api/runs/{run_id}/agents` 返回 mode、tasks、messages，受项目归属控制。任务记录包含角色、阶段、次数、加载的技能和时间。SSE 的 agent.progress 带 task_id，agent.message 通知收发角色和消息 ID。取消或中断后关闭未完成任务。删除项目时清理关联记录。
- 在 `agent/agents/*.md` 修改角色指令，文件头 tools 必须是 Python 已授权工具的子集。向 `agent/skills/<名称>/SKILL.md` 添加角色列表 roles、触发词 keywords 和正文即可扩展专业知识。技能按输入匹配，仅加载文本，不执行脚本。
- Windows 使用 `deploy/build-local-exe.ps1`，发行包内置 Node、Pi、角色和技能。运行 `dist/FlowChipStudio.exe --check-agent` 检查内核，再用 `python -m scripts.smoke_pi_exe` 在隔离的临时数据库中运行本地模拟模型测试。源码回归使用 `python -m pytest tests -q`，须先安装 pytest 和 agent 依赖。

## 启动与配置

Python 3.12。安装 `python -m pip install -r requirements.txt`。在两个终端使用相同的环境变量启动：

```text
python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
python -m backend.worker
```

必须设置 `FLOWCHIP_TOKENS`（JSON 对象，键是身份、值是至少 24 字符的随机访问令牌）或 `FLOWCHIP_LOGIN_CODE`（快捷登录码，至少 4 个字符）。可选项：

| 变量 | 用途 |
| --- | --- |
| `FLOWCHIP_LOGIN_CODE` | 快捷登录码（至少 4 字符），前端输入后自动换取会话令牌直连后端；也支持 JSON 多用户映射 `{"alice":"code1"}` |
| `FLOWCHIP_LOGIN_IDENTITY` | 单登录码模式对应的身份名，默认 `operator`（与默认安装令牌身份一致） |
| `FLOWCHIP_DATA` | 持久化目录，默认 `.flowchip`，API 和 Worker 必须一致 |
| `FLOWCHIP_LLM_KEY` 或 `DASHSCOPE_API_KEY` | 模型 API 凭证。与 `FLOWCHIP_LOGIN_CODE` 同时设置时，前端输入登录码即可直连后端和大模型；缺失时仍可手动出图 |
| `FLOWCHIP_LLM_PROVIDER` | 环境变量默认模型供应商，默认 `qwen` |
| `FLOWCHIP_LLM_MODEL` | 默认 `qwen-plus` |
| `FLOWCHIP_LLM_BASE_URL` | 默认百炼北京 OpenAI 兼容地址；按密钥所属工作空间修改 |
| `FLOWCHIP_CORS_ORIGINS` | 跨域前端来源白名单，逗号分隔；Vite 代理和同源反代无需设置 |
| `FLOWCHIP_SOLVER_EXECUTABLE` | 信任的求解启动器绝对路径；缺失时不会生成仿真结果 |
| `FLOWCHIP_SOLVER_TEMPLATE_VERSION` | 已安装且验证过的模板版本 |
| `FLOWCHIP_SOLVER_TIMEOUT` | 启动器超时，默认 1800 秒 |

Ubuntu 部署脚本安装到 `~/flowchip`，API 默认绑定 `127.0.0.1:18765`。需要已有 SSH 访问的开发者可运行 `ssh -N -L 8000:127.0.0.1:18765 aliyun`，前端继续使用 Vite 代理。服务配置和凭证存于服务器 `~/flowchip/flowchip.env`（权限 600）；修改环境变量后需要重启 API 和 Worker。生产发布需要站点管理员在对应 HTTPS 站点添加代理到此回环端口，保留 `/api` 路径并禁用 SSE 响应缓冲。

供站点管理员审查的独立 Caddy 站点配置（把示例域名换成实际 API 域名）：

```caddyfile
api.flowchip.example {
    @flowchip path /api/* /healthz
    reverse_proxy @flowchip 127.0.0.1:18765 {
        flush_interval -1
    }
    respond 404
}
```

首次服务启动并通过冒烟测试后，可运行 `sh deploy/enable-watchdog.sh`。该脚本只为当前用户追加一条启动检查任务，服务器重启或进程退出后由 cron 恢复服务。

## 通用大模型接入

后端支持按登录身份管理多个模型连接。设计需求解析和仿真报告共用模型工厂。现有 `FLOWCHIP_LLM_KEY` / `DASHSCOPE_API_KEY` 配置继续生效，用户设置默认连接后优先使用用户配置。环境变量 `FLOWCHIP_LLM_PROVIDER` 默认是 `qwen`，可改为供应商目录中的 ID，并同步设置模型名称、密钥和需要的 API 地址。

供应商目录包含 OpenAI、Anthropic Claude、Gemini、通义千问、DeepSeek、Moonshot/Kimi、智谱、豆包、硅基流动、OpenRouter、Azure OpenAI v1、Ollama 和自定义 OpenAI 兼容接口。Claude 使用 Anthropic 原生协议，其余使用 OpenAI Chat Completions 兼容协议。模型名称由用户填写，Azure 填部署名，豆包按账户要求填写模型 ID 或推理接入点。Azure 和自定义服务必须提供 `base_url`。不同地域的百炼、网关和本地服务可覆盖地址。选择的模型需要支持工具调用。

所有接口沿用 `Authorization: Bearer <FlowChip 访问令牌>` 鉴权，连接只对创建者可见。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/model-providers` | 查询供应商、协议和预设地址 |
| GET | `/api/model-configs` | 查询当前用户的连接 |
| POST | `/api/model-configs` | 创建连接，首个连接自动成为默认 |
| PUT | `/api/model-configs/{id}` | 替换连接配置，省略密钥可保留原密钥 |
| DELETE | `/api/model-configs/{id}` | 删除连接，删除默认连接后选择最早剩余连接 |
| POST | `/api/model-configs/{id}/default` | 设置默认连接 |
| POST | `/api/model-configs/{id}/test` | 实际请求模型并验证工具调用 |
| GET | `/api/model-configs/{id}/models` | 查询上游模型列表 |

创建连接的请求示例（密钥为占位符）：

```json
{
  "name": "我的 DeepSeek",
  "provider": "deepseek",
  "model": "填写供应商提供的模型 ID",
  "api_key": "替换为实际密钥",
  "timeout": 45,
  "max_retries": 1,
  "max_tokens": 8192
}
```

可选字段 `base_url` 覆盖供应商地址，`temperature` 默认省略以兼容模型自身限制。`timeout` 范围为 1–600 秒，`max_retries` 为 0–3，`max_tokens` 为 1–131072，默认 8192，实际可用范围还取决于模型。Ollama 可省略密钥。PUT 需要完整提交其余配置字段，省略 `api_key` 时保留已有密钥，修改供应商或地址时需要重新提供密钥。

### CAD 草稿与调用预算

CAD 智能体通过 `cad_workspace` 工具分段创建和追加脚本，用唯一匹配的原文局部替换。可分页读取代码、检查几何、回退到最后一个校验成功的版本。最终提交再次经过沙箱、几何检查、审查和用户确认。连续两次截断后停止，截断的工具参数不会执行。

草稿存入本地 SQLite 的 `runs.checkpoint_state`。进入 CAD 阶段后先保存规格，之后保存当前脚本和最近通过校验的脚本。若失败、取消或需要输入，在原对话点击「继续草稿」或发送同名消息。仅恢复同一项目、对话和父版本上一轮的 CAD 进度。新一轮重新计算预算和审查，不会恢复尚未完整接收的工具调用。未开启检查点时无法恢复。

| Worker 环境变量 | 默认值 | 控制范围 |
| --- | ---: | --- |
| `FLOWCHIP_MAX_AGENT_STEPS` | 20 | 一轮 Pi 协作的模型调用数，含并行审查 |
| `FLOWCHIP_MAX_TASK_OUTPUT_TOKENS` | 0 | 默认只统计累计输出，不设累计上限。显式设置正整数可启用任务额度。单次输出和调用次数限制仍生效。 |
| `FLOWCHIP_TRACE_OUTPUT_TAIL` | 0 | 截断时默认只记录遮盖后的末尾结构。设为 1 会在任务事件中保存最多 180 字符的可见输出片段，可能包含设计内容，仅建议在可信环境调试时开启。 |
| `FLOWCHIP_MAX_SAME_ERROR_RETRIES` | 2 | 同一错误允许的额外尝试数 |
| `FLOWCHIP_MAX_NO_PROGRESS_STEPS` | 3 | 连续无效输出和工具错误上限 |
| `FLOWCHIP_CHECKPOINT_ENABLED` | 1 | 设为 0 停用持久化和恢复 |

额度按提供商返回的输出用量扣除，缺失时按本次请求上限扣除。视觉监督、经验提炼和仿真结果分析共享额度。标题和 SDK 内部网络重试不属于本轮 Pi 规划预算。协作卡片显示累计额度、调用次数和当前草稿修订号。

中央供液、四向四级分叉、环形集流和单出口的示例脚本如下。所有长度使用 μm，通道高度由脚本外层的 `channel_height` 指定。默认参数生成 64 条末端流道。尺寸表示可用方形区域，DXF 导出流体轮廓。组件检查非相邻流道间距并尝试不同的首级分叉半径。固定高度矩形通道的三次方宽度分配仅是设计近似，仍需单独验证流量均匀性和可制造性。

```python
def build(chip):
    radial_bifurcation_tree(chip, size=40000, directions=4, levels=4,
                            root_width=800, inlet_diameter=2000,
                            collector_width=800, wall=100, exponent=3)
```

创建 Agent 任务时可传 `model_config_id` 指定连接，否则使用用户默认连接，再回退到环境变量配置。参数示例：

```json
{
  "message": "设计一个直通道芯片",
  "model_config_id": "创建连接返回的32位id"
}
```

任务仍通过 `POST /api/projects/{project_id}/agent-runs` 提交，需要原有的 `Idempotency-Key`。提交时将模型配置加密保存到任务中，后续切换、修改或删除连接不影响已提交的 Agent 任务及其仿真分析。手动设计任务也会保存提交时可用的默认模型配置。历史任务没有保存配置时使用当前配置。

连接测试成功返回 `ok: true`、`tool_calling: true` 和延迟，失败返回 `ok: false` 及错误码。测试会产生一次真实模型调用，可能计费。网络可达但不支持工具调用的模型也会测试失败。模型发现依赖上游的模型列表接口，不支持时返回 `MODEL_LIST_UNAVAILABLE`，仍可手动填写模型 ID。Anthropic 列表返回当前页及 `has_more`。

接口只返回 `has_api_key`，密钥及任务配置使用 Fernet 加密保存在 SQLite 中。加密密钥自动写入 `FLOWCHIP_DATA/llm.key`，API 和 Worker 必须共享同一数据目录，备份和恢复时需要同时保留数据库和该文件。Linux 上密钥文件权限为 600，Windows 上文件访问权限由数据目录的 ACL 管理。上游错误会转换为稳定错误码，响应不会转发上游异常原文。

本次实现提供后端接口，可通过 `/docs` 调用和检查请求结构。

OpenCode Go 的供应商 ID 为 `opencode_go`，默认使用 `https://opencode.ai/inference/go/openai/v1`。从模型列表选择 Go 账户可用的模型，或手动填写模型 ID。后端自动发送 `FlowChip-Studio/0.1` 客户端标识和 `x-opencode-session`，同一设计对话复用会话 ID。模型发现使用 `/inference/go/v1/models`。OpenCode Go 面向编码 Agent，其账户是否接受本应用的工程设计请求，以服务端实际响应为准。接口依据 [OpenCode Go 文档](https://opencode.ai/docs/console/go/) 和 [Harnesses 文档](https://opencode.ai/docs/console/harnesses/)。

## 求解启动器契约

工作站管理员安装可执行启动器，由 Worker 调用 `<executable> <job_directory> <template_version>`，工作目录是单个作业目录。输入为 `geometry.dxf`、`ports.json`、`parameters.json`。启动器负责从部署方配置载入经过验证的 `.mph`，按端口和单位校验边界、调用 COMSOL Batch、终止和清理其子进程、输出结果。退出码非零直接失败。成功必须写出非空的 `solution.mph`、`metrics.csv`、`velocity.png`、`pressure.png`、`streamlines.png` 和 `result.json`；进程标准输出和错误存为 `solver.log`。

`result.json` 必须包含 `converged: true`、`template_version`、`solver_version` 和 `metrics`。必需的有限数值：`pressure_drop_pa`、正值 `max_velocity_m_s`、不高于 0.01 的 `mass_balance_error_fraction`、不高于 0.05 的 `mesh_refinement_delta_fraction`。阈值是当前示例验收线，需要结合已验证的代表性工况调整。工作站重启后中断作业标记失败，不自动重跑。

## COMSOL MCP 仿真与远程算力接入

项目已内置基于 COMSOL Multiphysics（`comsolcompile` + `comsolbatch`）的 3D 层流仿真引擎与 MCP 服务器（`engineering/comsol_mcp.py`），自动从 CAD 产出的 `parameters.json`、`ports.json`、`preview.json` / `geometry.dxf` 构建 3D 几何并执行网格无关性校验，输出全套结果文件（`solution.mph`、`metrics.csv`、`velocity.png`、`pressure.png`、`streamlines.png`、`result.json`、`solver.log`）。

支持三种接入方式（按优先级生效）：

### 方式 1：本机直连（Local COMSOL MCP，stdio）

后端与 COMSOL 运行在同一台电脑时，只需设置：

```text
FLOWCHIP_COMSOL_MODE=local
```

可选变量：
- `FLOWCHIP_COMSOL_ROOT`：COMSOL 安装目录（未设置时自动探测，如 `D:\Software\COMSOL64\Multiphysics`）
- `FLOWCHIP_COMSOL_MESH_LEVEL`：基础网格等级（COMSOL `autoMeshSize`，默认 `6`）
- `FLOWCHIP_COMSOL_MESH_CHECK`：是否自动做一次加密网格对比（默认 `1`，设为 `0` 可跳过加快调试）
- `FLOWCHIP_COMSOL_CORES`：传给 `comsolbatch -np` 的 CPU 核心数

### 方式 2：云服务器部署 + 本机 COMSOL 算力中继（推荐，无需公网 IP / 端口映射）

适合将 FlowChip 部署在阿里云等 Linux 服务器、但算力在本机 Windows 电脑的场景。本机通过纯出站 HTTPS 主动拉取云端任务，在本地调用 COMSOL MCP 计算后回传结果。

1. **云端服务器**（`~/flowchip/flowchip.env`）配置：
   ```text
   FLOWCHIP_COMSOL_MODE=relay
   FLOWCHIP_COMPUTE_TOKEN=<至少32位随机密钥>
   ```
2. **本机 Windows 电脑**启动算力中继：
   ```powershell
   .\deploy\start-comsol-relay.ps1 -Server "https://api.flowchip.example" -Token "<与云端一致的密钥>"
   ```
   或直接运行：
   ```powershell
   python -m engineering.comsol_relay --server https://api.flowchip.example --token "<与云端一致的密钥>"
   ```
   连接成功后，`/api/capabilities` 会返回 `solver_configured: true`、`solver_mode: "relay"` 以及 `compute_nodes_online: 1`。

### 方式 3：云服务器部署 + 远程 Streamable HTTP MCP（SSH 反向隧道 / Tailscale / FRP）

如果你更习惯通过 SSH 反向隧道或 Tailscale 组网直接暴露本机 MCP 服务：

1. **本机 Windows 电脑**启动 HTTP MCP 服务：
   ```powershell
   .\deploy\start-comsol-mcp-http.ps1 -Token "<MCP密钥>" -Port 18766
   ```
2. **本机建立 SSH 反向隧道**到云服务器：
   ```powershell
   ssh -N -R 18766:127.0.0.1:18766 user@your-server
   ```
3. **云端服务器**配置：
   ```text
   FLOWCHIP_COMSOL_MCP_URL=http://127.0.0.1:18766/mcp
   FLOWCHIP_COMSOL_MCP_TOKEN=<MCP密钥>
   ```

### 外部 MCP 客户端接入（Cursor / Claude Desktop / Antigravity）

```json
{
  "mcpServers": {
    "flowchip-comsol": {
      "command": "d:\\Project\\FlowChip\\.venv\\Scripts\\python.exe",
      "args": ["-m", "engineering.comsol_mcp"]
    }
  }
}
```

提供工具：`comsol_status`、`run_comsol_simulation`、`run_comsol_job`。

这版 CAD 输出直通道、T 型、Y 型的 DXF 轮廓、预览和端口数据。STEP、DWG、更多结构、团队成员配置和 COMSOL 模板/启动器属于后续集成；当前授权按项目所有者隔离。仿真报告中的模型建议为待复算建议。接口契约见 [前后端联调契约](../Document/前后端联调契约.md)。

### 多层设计与视觉监督

多层脚本使用 layer、via 和 alignment_marks，导出按命名层区分的 DXF。当前不支持多孔膜跨层耦合求解。
质量守恒相对误差默认最多 1%，可用 FLOWCHIP_MASS_BALANCE_LIMIT 配置大于 0 且小于 1 的小数。
视觉诊断跳过时不会记录为审核通过。自动提取的经验归属当前用户，须在原理库审核启用后才能被检索。
