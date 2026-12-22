# Windows 迁移记录

工作树为 multi-agent，起点为 b6a04f7。上级仓库不参与。原始五项检查通过，Python 76 项，前端 24 项。测试使用临时数据库、固定模型回复、模拟求解器，不读取用户凭据。

## 第一阶段

FLOWCHIP_SCHEDULER 可取 pi（默认）或 legacy。首次调度时写入 run_scheduler，后续工程任务按 run_id 读取同一版本。回退前让已有任务结束，退出旧进程，再在 PowerShell 中设置 $env:FLOWCHIP_SCHEDULER='legacy' 并启动，新任务生效。保留数据库 v5 的附加表，勿删除历史或重新提交进行中的任务。

|角色|输入与能力|出口和反馈|
|---|---|---|
|main|历史、当前请求、父版本，submit_design_spec、ask_clarification|回答、补参、进入 CAD 或锁定现有几何进入仿真|
|cad|规格、预检、原理和草稿，propose_design、propose_cad_script、cad_workspace、已有 blocks 的 patch_blocks，受 profile 限制|草稿检查点、修订、视觉、仿真或复核|
|simulation|几何端口、视觉备注、原理，configure_simulation、ask_clarification|几何绑定校验、补参或复核|
|review、audit|同一只读候选，submit_review，团队模式并行|向 main 反馈，分歧交用户，单一偏差按原范围返工|
|cad_vision|预览和原理，文本模型跳过|向 cad 提出最多两轮视觉修订、向 main 提醒或给 comsol_vision 留备注|
|comsol_vision|求解成功后的图像、指标和备注|向 cad_vision、cad、simulation 反馈|
|analysis|已验证指标，只读无工具|分析报告，失败保留工程结果|
|principle_distiller|视觉修订成功、用户纠正或仿真警告|独立调用，经验待审核|

协议 v2 使用 run_id、请求 id、task_id、parents 及调用标识。Pi 管理消息、重试、工具实参、协作和结束。Python 负责可信配置、权限、校验、事件和持久化。模型与辅助调用共用 Budget.invoke 的锁和预留，后续 worker 从进度事件恢复。两次 CAD 截断停止，默认三次停滞保护。管道错误不自动切换或重放。test_scheduler.py 将数据库标识归一为角色，比较两种调度的父边、用量、蒸馏来源和报告。
第一阶段结束与第三阶段起点为同一状态。五项退出码均为 0，后端 78 项通过，40 条 Shapely 弃用警告，前端 24 项通过。

## 第三阶段

第一阶段回退点为 2125fce。第三阶段沿用阶段一结束时的五项检查作为起始基线。新增 desktop_stdio、services、Electron pipe 和渲染端传输适配。复查中将初始草稿选择交给 Pi，剩余步数直接取自 Budget，取消进程使用工程模块原有的 Windows 进程树终止逻辑。

桌面默认链路为 React → preload 的 fc:local → Electron → JSONL stdio → Python 共享业务函数。Python 通过 APIRouter 注册表查找函数，使用相同的字段校验、归属和数据库，直接调用 endpoint，不启动 ASGI 应用、Uvicorn 或本机 HTTP 客户端。注册表仍依赖 FastAPI 的参数元数据，升级 FastAPI 时须复测。Web 和显式远程地址保留 HTTP/SSE。开发版读取 Vite，生产版通过 Electron 协议处理器在原存储源下从 dist 读取静态文件，保留 localStorage。显示的本机 URL 不代表正在监听端口。

本地文件和事件流用 pull 读取，文件块 64 KiB。仅传递幂等键和事件游标，身份来自本机服务。桌面请求体上限 16 MB，当前业务上传为 JSON，未新增任意路径文件接口。真实工程操作只由原有 runs/jobs 队列执行。进程退出不自动重放。单目录启动器锁和原 worker 锁共同防止重复启动。切换目录或回退前先排空任务，退出应用，确认旧 worker 已退出。未验证真实用户目录迁移。

### Windows 启动与回退

在 multi-agent 根目录运行。以下以独立测试目录为例，正式使用时保留已有数据目录和用户配置，切勿让两个版本同时打开它。

```powershell
$env:FLOWCHIP_DATA = Join-Path (Get-Location) '.flowchip\desktop-preview\data'
$env:FLOWCHIP_SCHEDULER = 'pi'
$env:FLOWCHIP_DESKTOP_TRANSPORT = 'ipc'
npm --prefix frontend run desktop
```

只回退传输时设置 $env:FLOWCHIP_DESKTOP_TRANSPORT='http'，保留 pi。只回退调度时设置 $env:FLOWCHIP_SCHEDULER='legacy'，保留 ipc。退出后重新运行 npm --prefix frontend run desktop 即可。Web 单独启动命令为 .\.venv\Scripts\python.exe -m backend.local_launcher --no-browser。不要和桌面共用正在运行的数据目录。

### 验证

- 最终五项基准命令均退出 0。Agent TypeScript、前端类型检查、Vite 生产构建通过，前端 24 项通过。两种调度分别通过当时全部 80 项 Python 测试。后续新增中断恢复和工具重放拒绝两项。Shapely 的 resolution 弃用警告仍有 40 条。
- 调用 node frontend/tests/desktop.cjs 测试源码服务，追加 dist/FlowChipStudio.exe 可测试打包后端。测试占用 18765，用动态回环端口模拟供应商，使用临时数据库，覆盖模型配置、原理增改删、团队并行审批、事件订阅与取消、CAD 生成和文件下载。两种均通过。临时模拟模型使用 NO_PROXY 防止代理干扰，不修改系统设置。
- .\.venv\Scripts\python.exe -m PyInstaller --noconfirm FlowChipStudio.spec 构建后端。frontend 下用 .\node_modules\.bin\electron-builder.cmd --win --x64 --dir --publish never --config.electronDist=node_modules/electron/dist --config.win.signAndEditExecutable=false 构建未签名目录版。已校验内嵌 main.mjs 与工作树构建字节一致。未制作或验证安装器。
- Electron 使用 --desktop-smoke 测试隔离目录下的 DOM 和 IPC 健康检查。源码静态版、Vite 28419、Windows win-unpacked 均返回 0。另测本机 HTTP 回退的 healthz 和 capabilities，Pi 保持可用。未连接外部远程部署。
- Windows 临时父子进程树取消通过。无真实 COMSOL、真实模型请求或真实工程验证。模拟流程不能替代求解准确性验证。未操作原有无启动器的两条 worker，最终以独立配置运行。
最终默认 Pi 全量复跑 82 passed，40 warnings，67.35 秒。
