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
