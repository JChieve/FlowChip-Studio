# FlowChip 后端

Python 3.12。安装 `python -m pip install -r requirements.txt`。在两个终端使用相同的环境变量启动：

```text
python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
python -m backend.worker
```

必须设置 `FLOWCHIP_TOKENS`（JSON 对象，键是身份、值是至少 24 字符的随机访问令牌）。可选项：

| 变量 | 用途 |
| --- | --- |
| `FLOWCHIP_DATA` | 持久化目录，默认 `.flowchip`，API 和 Worker 必须一致 |
| `FLOWCHIP_LLM_KEY` 或 `DASHSCOPE_API_KEY` | 模型 API 凭证。缺失时仍可手动出图 |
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

## 求解启动器契约

工作站管理员安装可执行启动器，由 Worker 调用 `<executable> <job_directory> <template_version>`，工作目录是单个作业目录。输入为 `geometry.dxf`、`ports.json`、`parameters.json`。启动器负责从部署方配置载入经过验证的 `.mph`，按端口和单位校验边界、调用 COMSOL Batch、终止和清理其子进程、输出结果。退出码非零直接失败。成功必须写出非空的 `solution.mph`、`metrics.csv`、`velocity.png`、`pressure.png`、`streamlines.png` 和 `result.json`；进程标准输出和错误存为 `solver.log`。

`result.json` 必须包含 `converged: true`、`template_version`、`solver_version` 和 `metrics`。必需的有限数值：`pressure_drop_pa`、正值 `max_velocity_m_s`、不高于 0.01 的 `mass_balance_error_fraction`、不高于 0.05 的 `mesh_refinement_delta_fraction`。阈值是当前示例验收线，需要结合已验证的代表性工况调整。工作站重启后中断作业标记失败，不自动重跑。

这版 CAD 输出直通道、T 型、Y 型的 DXF 轮廓、预览和端口数据。STEP、DWG、更多结构、团队成员配置和 COMSOL 模板/启动器属于后续集成；当前授权按项目所有者隔离。仿真报告中的模型建议为待复算建议。接口契约见 [前后端联调契约](../Document/前后端联调契约.md)。
