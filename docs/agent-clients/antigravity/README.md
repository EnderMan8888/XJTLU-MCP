# Google Antigravity 接入说明（Windows）

更新：2026-11-27（北京时间）。记录 Google Antigravity（Antigravity 2.0 桌面端、Antigravity IDE 与 `agy` CLI 共用配置）在 Windows 上接入 XJTLU-MCP 的方式、工作台一键安装实现与验证范围。开发、文档与构建均在外层工程进行。

## 1. 客户端配置入口

| 项目 | 说明 |
| --- | --- |
| 适用端 | Antigravity 2.0 桌面端、Antigravity IDE、Antigravity CLI（共用同一全局配置） |
| 全局 MCP 配置 | `%USERPROFILE%\.gemini\config\mcp_config.json`（工作台支持通过 `ANTIGRAVITY_CONFIG_DIR` 覆盖目录以做隔离测试） |
| 工作区级配置 | `<workspace>\.agents\mcp_config.json`（若存在同名 `xjtlu` 条目，按 Antigravity 优先级会覆盖全局配置） |
| 传输与地址 | Streamable HTTP，`url: "http://127.0.0.1:39527/mcp"`（兼容历史别名 `serverUrl`） |
| 凭据方式 | `headers.Authorization` 写入 `Bearer <访问密钥>`（Antigravity 的 `mcp_config.json` 不会在 JSON 字符串中展开环境变量占位符） |
| 客户端查看入口 | Antigravity App：**Customizations → Installed → MCP Servers**；Antigravity IDE：Agent 面板右上角 **`...` → MCP Servers → Manage MCP Servers → View raw config** |

## 2. 无密钥配置示例

写入 `%USERPROFILE%\.gemini\config\mcp_config.json` 的结构（见 [mcp.xjtlu.example.json](mcp.xjtlu.example.json)）：

```json
{
  "mcpServers": {
    "xjtlu": {
      "url": "http://127.0.0.1:39527/mcp",
      "headers": {
        "Authorization": "Bearer <从「Agent 连接」页复制的访问密钥>"
      }
    }
  }
}
```

要点：

- Antigravity 仅支持 Stdio 与 Streamable HTTP（不支持旧版 HTTP+SSE），直接提供 `url` 即可，无需额外 `type` 字段；读取和卸载时同时兼容旧版 `serverUrl` 字段。
- 首次初始化的 Antigravity 可能会生成 0 字节的空 `mcp_config.json`，工作台会将其视为有效空配置并写入完整 JSON。
- `headers.Authorization` 按原样发送，因此需要包含 `Bearer ` 前缀。
- 工作台只监听本机 `127.0.0.1:39527/mcp`，校验 `Host`、`Origin` 与独立 Bearer 密钥；学校账号、Cookie 与签名链接留在工作台内。

## 3. 安装、卸载与密钥重置

### 一键安装（推荐）

在工作台「Agent 连接 → Antigravity」卡片点击 **「安装」**（已安装后显示 **「重新安装」**）。主进程会：

1. 读取 `%USERPROFILE%\.gemini\config\mcp_config.json`（文件不存在或为空时自动初始化）；
2. 仅写入或更新 `mcpServers.xjtlu`，保留同文件中的其他 MCP 服务和其他顶层字段；
3. 若已有同名 `xjtlu` 指向其他服务，拒绝覆盖并提示；若 JSON 无法解析，拒绝覆盖并提示手动修正；
4. 首次向非空配置写入 `xjtlu` 前留一份 `mcp_config.json.bak-before-xjtlu` 备份，采用临时文件 + 重命名原子落盘；
5. 访问密钥全程在主进程处理，不经渲染器、命令行或日志。

完成后重新打开 Antigravity（或在 **Customizations → MCP Servers** 刷新），在新会话调用 `get_connection_status` 验证。

### 手动配置

1. 保持 XJTLU-MCP 工作台运行并已开启「Agent 连接」。
2. 在「Agent 连接」顶卡点击 **「复制 Antigravity 配置」**。
3. 打开 `%USERPROFILE%\.gemini\config\mcp_config.json`，将 `mcpServers.xjtlu` 合并进去并保存。
4. 重新打开或刷新 Antigravity 后，在新会话验证。

### 卸载

- 在工作台「Agent 连接 → Antigravity」点击 **「卸载」**，或运行 `Uninstall.exe` 统一清理。
- 卸载仅移除指向本机 XJTLU-MCP 端点的 `mcpServers.xjtlu`，保留其他 MCP 服务器和配置字段。

### 密钥重置后重新配对

1. 在工作台「Agent 连接」点击 **「重置访问密钥」**（旧密钥立即失效）。
2. 在 Antigravity 卡片点击 **「重新安装」**（此时密钥状态会显示「密钥已变更，请重新配对」），或重新复制配置更新 `headers.Authorization`。
3. 重新打开或刷新 Antigravity 生效。

## 4. 实测与验收结果（脱敏）

| 状态 | 结果 | 依据 |
| --- | --- | --- |
| 配置已保存 | 已完成 | 用户通过工作台「Agent 连接 → Antigravity → 安装」写入 `%USERPROFILE%\.gemini\config\mcp_config.json` |
| MCP 已连通（客户端内） | 已验证 | Antigravity 重启后发现全部 **20 项** `xjtlu` 工具，并在对话内直接调用成功（2026-11-27） |
| 只读工具实机调用 | 已验证 | `get_connection_status`、`get_timetable`、`get_attendance_summary` 均返回 `ok: true`、`stale: false`、`complete: true` |
| 学校服务状态 | 部分已连接 | 当时 AMS、eBridge 为 `connected`；图书馆、LMC、西浦邮箱为 `idle`（按需在桌面工作台连接） |

- **隔离定向验证**：`npm run build`（含 `tsc --noEmit`）通过；`tests/antigravity.test.ts`（1/1）与 `tests/mcp.test.ts`（19/19）全部通过，使用隔离目录与虚构数据核对 0 字节空文件初始化、合并保留、备份、幂等、密钥轮换、旧 `serverUrl` 兼容、冲突保护、坏文件拒绝、卸载及 20 项工具发现。
- **验证边界**：实机调用仅使用只读缓存查询，未执行图书馆预约、LMC 文件下载或邮件发送，未记录个人课程明细、访问密钥、学校账号或会话信息。

## 5. 代码改动清单

| 文件 | 改动 |
| --- | --- |
| `src/main/antigravity.ts` | `inspectAntigravityAgent`、`installAntigravity`、`uninstallAntigravity`、`antigravityConfigEntry` |
| `src/shared/mcp.ts` | `AGENT_CLIENTS` 与 `McpConfigFormat` 增加 `'antigravity'` |
| `src/main/mcp-service.ts` | `copyConfig('antigravity')` 输出 `mcpServers.xjtlu` |
| `src/main/index.ts` | 注册 `antigravity` 客户端安装/卸载/状态检查及配置复制格式 |
| `src/main/release-maintenance.ts` | `Uninstall.exe` 卸载清理纳入 Antigravity |
| `src/renderer/src/McpPage.tsx` | 顶卡增加「复制 Antigravity 配置」，卡片区增加「Antigravity」安装卡片 |
| `tests/antigravity.test.ts` | 隔离目录定向测试 |
| `tests/mcp.test.ts` | 补充 `copyConfig('antigravity')` 与 20 项工具发现及 `get_connection_status` 联通检查 |
| `docs/windows-release-and-uninstall.md` | 补充 Antigravity 卸载清理范围 |
