# FlowChip Studio — 本地 Agent 一键部署指南

本模式将 FlowChip Studio 的后端、数据库、CAD 生成与仿真全部运行在你自己的电脑上：
- **所有数据留在本地**：默认保存在 `~/.flowchip-studio/`（包含项目记录、CAD DXF、仿真结果与加密保存的 API Key）。
- **自带 API Key（BYOK）**：无需依赖任何云端账号，启动后在工作台「设置 → 模型」填写你自己的大模型 API Key（支持 OpenAI、Claude、Gemini、DeepSeek、通义千问、Kimi、智谱、豆包、Ollama 等）。
- **免登仅本机可访问**：仅监听 `127.0.0.1:18765`，同时支持从公网 Qoder 静态站点直接连接你本机的 Agent。

## 快速启动

### Windows
双击运行仓库中的：
```bat
deploy\start-local.bat
```

### macOS / Linux
在终端执行：
```bash
bash deploy/start-local.sh
```

### 常用参数
```bash
# 指定端口（默认 18765）
python -m backend.local_launcher --port 18765

# 指定数据存储目录
python -m backend.local_launcher --data-dir "D:\MyFlowChipData"

# 启动但不自动打开浏览器
python -m backend.local_launcher --no-browser
```

## 打包免安装独立可执行程序（Windows `.exe`）

如果需要分发给未安装 Python 的普通用户，可一键打包包含前后端与全部案例资产的单文件 `dist\FlowChipStudio.exe`：

```powershell
powershell -ExecutionPolicy Bypass -File deploy/build-local-exe.ps1
```

打包完成后，用户直接双击 `FlowChipStudio.exe` 即可启动本地 Agent 并自动打开浏览器工作台。
