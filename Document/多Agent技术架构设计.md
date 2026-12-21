# FlowChip Studio 多 Agent 技术架构设计

**v1.0 · 2026-12-15 · 目标架构与分阶段实施计划**

> **当前实现**　Pi 为唯一内核。支持 Markdown 角色、按需 Skills、独立模型连接、CAD、仿真配置、只读审查、结果分析、一次定向返工与 SSE。团队模式提供双人并行复核、任务记录、消息传递与冲突追问。Node 管理隔离的 Pi 实例，Python 代理模型调用、权限校验及业务存储。接口与打包步骤见[后端说明](../backend/README.md)。下文中的阶段计划和早期协议仅用于设计对照，多候选分支与任意成员自由通信未实现。

FlowChip Studio 采用 **TypeScript + Pi Agent Core** 处理模型交互和任务委派，沿用 **Python + MCP** 执行 CAD 与 COMSOL 工程任务。默认启用 **Subagents**，简单请求由主 Agent 直接处理。复杂任务按需启用 **Agent Teams**。两种协作方式共用同一套运行时、权限和任务记录。

本文取代[早期选型稿](./多Agent架构选型与迁移方案.md)的技术建议。[现有系统架构](./技术栈与系统架构.md)与[前后端联调契约](./前后端联调契约.md)用于核对迁移前行为。下文新增接口、目录和限制均为设计建议。

## 1. 架构决策

| 决策 | 采用方案 | 理由与代价 |
| --- | --- | --- |
| Agent 内核 | 官方 Pi Agent Core，运行于独立 Node.js 进程 | 复用模型与工具调用循环。发行包需携带兼容的运行环境，并处理进程退出与取消 |
| 协作 | 主 Agent 按需委派，后续增加任务板和消息 | CAD 与仿真存在顺序依赖。只让可独立完成的工作并行，减少重复上下文和协调开销 |
| 工程能力 | 保留 Python 几何库、Pydantic 校验与 MCP 服务 | 复用 CAD、COMSOL 和已有求解环境。跨语言边界需维护版本化契约 |
| 业务与数据 | 首期沿用 FastAPI、Worker、SQLite 和本地文件 | 保留鉴权、版本、幂等确认、取消和产物管理。由 Python 服务统一写业务数据库 |
| 框架迁移 | 已移除旧图编排，保留 LangChain 模型适配 | 图调度与模型适配分批迁移，避免同时改变模型行为和工程执行路径 |

本方案优先简化 Agent 的扩展方式。是否降低安装包体积、内存或启动时间，需要在 Windows 打包版本上实测。

## 2. 系统边界

```mermaid
flowchart TB
    UI["React + TypeScript 工作台"] <-->|"HTTP / SSE"| API["FastAPI · 身份、项目、确认"]
    API <--> DB[("SQLite · 版本、任务、事件")]
    W["Python Worker"] <--> DB
    W <-->|"独立进程 · JSONL"| PI["TypeScript · Pi Agent Core"]
    PI --> MAIN["主 Agent"]
    MAIN --> SUB["CAD、仿真、审查、分析专家"]
    MAIN --> REG["工具注册表与权限检查"]
    SUB --> REG
    REG -->|"只读查询与草稿校验"| BR["Python 工具适配层"]
    BR --> GEO["几何检查与预览"]
    W -->|"仅已确认的 job_id"| MCP["工程 MCP 服务"]
    MCP --> CAD["CAD / FreeCAD"]
    MCP --> SIM["COMSOL"]
    W --> FS["本地产物目录"]
```

**工程提交权归 Worker。** 主 Agent 可以提出设计和仿真配置。用户确认后，API 在事务中创建版本及工程作业，Worker 再调用工程工具。模型无权直接执行求解、修改已确认版本或绕过确认。

每轮由 [Worker](../backend/worker.py) 启动一个 Node 子进程，按顺序创建隔离的 Pi 实例。团队复核使用两个额外的短生命周期 Node 进程，并行读取同一候选快照。求解成功后独立启动只读分析角色。

## 3. 三种工作模式

| 模式 | 适合的请求 | 调度方式 | 结束条件 |
| --- | --- | --- | --- |
| Single Agent | 查询版本、解释已有指标 | 主 Agent 直接调用只读工具 | 返回回答或请求补充信息 |
| Subagents，默认 | 修改几何、配置仿真、审查变更 | 主 Agent 委派，专家回传结构化结果 | 主 Agent 汇总一份可确认提案 |
| Agent Teams，按请求启用 | 比较多个候选方案、独立评审 | 负责人分配任务，成员通过任务板和消息协作 | 负责人消解冲突，汇总候选差异并交用户选择 |

模式决定协作方式，所有模式执行相同的权限和用户确认规则。默认模式允许零次委派。只读问题无需启动完整团队。

### 3.1 角色与交付物

| 角色 | 输入 | 可交付内容 | 权限边界 |
| --- | --- | --- | --- |
| 主 Agent | 原始需求、对话、父版本摘要 | 需求规格、任务分配、追问、最终提案 | 只允许主 Agent 提交待确认提案 |
| CAD 工程师 | 需求规格、父版几何、允许修改的范围 | 几何草稿或局部补丁、变更摘要 | 只改候选几何 |
| 仿真工程师 | 已校验几何、端口、用户条件 | 绑定几何摘要的仿真配置 | 只写配置，无权启动求解 |
| 审查工程师 | 原始需求、澄清记录、父子版本差异、配置 | 问题清单、依据、建议返工角色 | 只读，可要求补充证据 |
| 结果分析师 | 实际求解状态、指标和产物引用 | 结果解读、未验证的优化建议 | 只读，不将预测写成实测结果 |

首期由主 Agent 负责需求提取，沿用 [DesignSpec](../backend/agent.py) 的新建、修改和仅仿真三类意图。需求提取若需独立评估或专用模型，再拆成单独角色。

### 3.2 运行时分工

- **Pi Agent Core** 负责单个 Agent 的模型调用、工具执行循环和事件。FlowChip 在外层实现委派、任务预算、角色注册、审批与跨进程通信。
- **角色调度** 由 Worker 选择授权的后继角色并交给 Pi 创建独立实例。子任务不能递归创建团队。每次交接只传所需的项目数据。
- **Skills** 存放可按需加载的专业方法、样例和检查清单。新增 Skill 不自动授予工具权限。
- **Tools 与 Hooks** 由代码维护白名单。调用前核验身份、项目、工具和参数，调用后校验结构与版本。子任务结束前检查交付物。可由代码确定的约束由程序裁决。
- **项目记忆** 以已确认版本、用户澄清和实际产物为依据。子 Agent 只接收任务所需快照。未确认草稿、模型推断和其他项目的历史不能作为已确认事实。

## 4. 一次请求如何执行

以“把主通道宽度改成 120 μm，其他结构不变，沿用原流量仿真”为例。

```mermaid
sequenceDiagram
    actor U as 用户
    participant W as API 与 Worker
    participant M as 主 Agent
    participant C as CAD 专家
    participant S as 仿真专家
    participant R as 只读审查专家
    U->>W: 提交请求与父版本
    W->>M: 传入需求和版本快照
    M->>C: 只修改主通道宽度
    C-->>M: 返回补丁与几何校验结果
    M->>S: 依据新几何匹配原有端口
    S-->>M: 返回仿真配置及几何摘要
    M->>R: 对照原始需求与版本差异
    R-->>M: 返回问题清单
    alt 条件缺失或存在歧义
        M-->>W: 请求澄清
        W-->>U: 提问并暂停
    else 校验通过
        M-->>W: 返回单一提案
        W-->>U: 展示变更、预览和仿真条件
        U->>W: 确认提案
        W->>W: 创建版本和工程作业，调用 MCP
        W-->>U: 返回实际产物与指标解读
    end
```

可定位的偏差先退回责任角色，首版每轮最多一次跨角色返工。几何变化使旧端口映射、仿真配置和审查结论失效。若原流量缺失或端口无法唯一对应，向用户追问。仅仿真请求锁定父版几何，禁止自动改图。

## 5. 接口与状态管理

### 5.1 Python 与 TypeScript 的通信

首期采用 FlowChip 自定义的 JSONL 协议。Worker 与 Node 子进程通过标准输入输出双向交换消息，标准错误用于脱敏日志。此协议是应用层设计，与 Pi Coding Agent 的 CLI RPC 分开维护。

| 方向 | 消息类型 | 用途 |
| --- | --- | --- |
| Worker → Node | run.start | 发送首个角色、提示词、输入及授权工具名 |
| Node → Worker | model.request | 通过 Python 模型适配器请求模型输出 |
| Node → Worker | tool.request | 指定原始调用 ID，由 Python 校验并执行已授权工具 |
| Worker → Node | response | 依据请求 ID 返回结果、校验反馈或下一个角色定义 |
| Node → Worker | run.result、run.error | 通知完成或中止。Worker 只使用 Python 端已校验的输出 |

取消时由 Worker 停止执行进程，子进程随标准输入管道关闭而退出。以下为前端 SSE 进度数据。


```json
{
  "task_id": "task_cad_01",
  "agent": "cad",
  "stage": "completed",
  "attempt": 1
}
```

由 Worker 绑定真实用户和项目，不能信任模型传入的身份。Node 模型适配器通过受控通道获取本轮所需配置，密钥不得进入提示词、命令行参数、日志或 SSE。协议使用共享 JSON Schema 和跨语言样例测试，最终设计仍由 Python 的 [Design 模型](../backend/schema.py) 校验。

### 5.2 状态、取消与恢复

1. **沿用业务契约。** 保留 `answer` 与可选 `proposal`，Worker 完成预览后发出 `decision.required`。沿用 `needs_input`、`awaiting_confirmation` 和 `engineering` 等状态。新角色进度通过 SSE 增量展示，前端保留一条主回复和一个确认入口。
2. **防止陈旧写入。** 校验结果绑定父版本和几何摘要。若用户在确认时更改参数，重新校验受影响部分并展示更新预览。重复确认沿用现有幂等键和决定 ID。
3. **控制预算。** 全轮共享模型调用数、Token、并发和时间预算，计入所有子 Agent 与重试。超限时停止委派，返回已完成部分和阻塞原因。
4. **取消与崩溃。** Worker 标记取消后停止全部子任务，超时则回收子进程树，丢弃迟到提案。崩溃恢复以数据库已提交状态为准，核对已有作业后才能重试，避免重复求解。
5. **团队协作**　SQLite 的 agent_settings、agent_tasks 与 agent_messages 分别存储加密角色配置、任务状态和协作消息。团队模式下，复核意见汇总至主角色，同一目标只返工一次，不同目标交由用户澄清。

## 6. 建议目录

```text
frontend/                       React 工作台、SSE 进度和确认
agent/                          新增 TypeScript 运行时
  runtime/
    agent-manager.ts            角色注册、创建、取消与预算
    subagent.ts                 单次委派和结果回收
    context.ts                  上下文裁剪与项目快照
    hooks.ts                    工具与交付物校验
    team.ts                     后续团队调度
    message-bus.ts              后续成员通信
    task-board.ts               后续任务分配与依赖
  agents/                       main.md、cad.md、simulation.md、reviewer.md、analysis.md
  skills/                       每项技能一个目录和 SKILL.md
  tools/                        工具定义、参数约束和调用适配
  providers/                    模型适配、用量及错误映射
  transport/                    Worker 通信与事件转换
contracts/                      跨语言 JSON Schema 和样例
backend/                        保留 FastAPI、Worker、鉴权与 SQLite 存储
engineering/                    保留 Python CAD、COMSOL 与 MCP
tests/                          路由、契约、权限和工程回归用例
```

SQLite 和工程文件继续使用现有数据目录。目录规划不要求移动用户数据或重新导入项目。

## 7. 实施顺序与验收

| 阶段 | 交付内容 | 进入下一阶段的条件 |
| --- | --- | --- |
| P0 基线 | 固定模型响应和典型请求，记录现有行为、成本与延迟 | 覆盖新建、局部修改、仅仿真、追问、拒绝、取消、重复确认 |
| P1 最小链路 | 新增 Pi 运行时与 Worker 适配器，先接一个只读工具和一个 CAD 子 Agent | Windows 本地版和服务端均能启动、取消、回收进程，原前端能展示预览 |
| P2 默认专家模式 | 接入仿真、审查、分析、Skills、Hooks 和角色进度 | 旧端口配置不会误用，未确认不入队，重复确认只创建一份作业，跨用户数据隔离 |
| P3 切换与清理 | 已移除旧图及回退开关，保留 LangChain 供应商适配 | 在独立环境执行回归测试、依赖检查及 Windows 打包检查 |
| P4 可选团队模式 | 已实现并行复核、任务记录、结构化消息和冲突处理 | 多方案并行生成及开放式团队任务认领仍属扩展方向 |

**部署与恢复**　当前只有 Pi 内核。升级前备份业务数据库、密钥与文件目录。中断时先检查 run_id 及其工程作业记录，防止重复求解。

**验证指标**　使用相同模型、父版本和输入，分别记录明确约束满足率、非预期修改率、错误端口映射率、每份有效提案成本、P95 等待时间、冷启动耗时、峰值内存和发行包体积。首轮对照重点验证 Subagents，团队模式另做独立评估。

## 8. 设计参考

- [Pi Agent Core](https://github.com/earendil-works/pi/tree/main/packages/agent) 用于了解运行时边界。[Pi Subagents](https://pi.dev/packages/pi-subagents?name=pi-coding-agent) 作为委派模式参考。
- Claude Code 的 [Subagents](https://code.claude.com/docs/en/sub-agents)、[Skills](https://code.claude.com/docs/en/skills) 和 [Hooks](https://code.claude.com/docs/en/hooks) 用于角色隔离、知识加载和工具校验设计。
- [Claude Code Agent Teams](https://code.claude.com/docs/en/agent-teams)、[DS-Bot](https://github.com/Fei-Craft/DS-Bot) 和 [OpenBots](https://github.com/kvasirasia/openbots) 用于比较团队通信、任务归属和工作台交互。首期无须安装这些应用。
