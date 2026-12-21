# FlowChip Studio — 本地 Agent（免安装 `.exe`）指南

FlowChip Studio 本地 Agent 将后端、数据库、CAD 生成与仿真全部运行在用户自己的电脑上：
- **免安装 Python 和 Node.js**：直接下载 `FlowChipStudio.exe` 双击运行即可。
- **本地存储**：使用云模型时，请求所需的设计数据会发送至所选模型服务。工程文件默认保存在 `~/.flowchip-studio/`（包含项目记录、CAD DXF、仿真结果与加密保存的 API Key）。
- **自带 API Key（BYOK）**：启动后在工作台「设置 → 模型与 API」填写你自己的大模型 API Key（支持 OpenAI、Claude、Gemini、DeepSeek、通义千问、Kimi、智谱、豆包、Ollama 等）。
- **公网网页自动联动**：打开 Qoder 等纯静态站点进入工作台时，网页会自动探测本机 `127.0.0.1:18765` 并无缝连接。

## 开发者打包 `FlowChipStudio.exe`

### 方式 1：GitHub Actions 自动打包发布（推荐）
在 GitHub 仓库的 **Actions → Build & Release FlowChipStudio.exe** 点击 **Run workflow**（或推送 `v*` 标签），会自动在 Windows Runner 上编译并发布到 GitHub Releases，网页端下载按钮即可直接下载最新版本。

### 方式 2：本机手动打包
准备 Node.js 24、Python 3.12、项目虚拟环境和前端依赖。打包脚本编译 Pi 并将运行时、角色和技能一起放入 EXE。可使用 `dist\FlowChipStudio.exe --check-agent` 做离线验证。
在项目根目录的 PowerShell 中执行：
```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\build-local-exe.ps1
```
产物位于 `dist\FlowChipStudio.exe`。
