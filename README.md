# Unified Usage

![Unified Usage](assets/cover.png)

> 预览中的额度、用量与费用均为模拟数据。

适用于 [Orca](https://github.com/stablyai/orca) 的本地多模型额度、Token 消耗与 Cursor 活跃度统一看板插件（`v0.4.5`）。

全部数据均在本机以只读方式采集与聚合，不向任何第三方服务上传会话或用量信息。

## 核心功能

- **实时额度池监控**：集中展示 Antigravity（Gemini 5h / 周、3P 5h / 周）、Codex（5h / 周）与 Cursor（周 / Other 月）的剩余额度百分比、重置时间与倒计时，自动识别窗口过期状态。
- **每日消耗趋势图**：按日以堆叠柱状图展示各 Provider（Antigravity、Codex、Claude、OpenCode、Muse、Cursor 估算）的 Token 消耗变化，支持切换「今日 / 近 7 天 / 近 30 天 / 全部」。
- **全模型汇总与费用估算**：按来源聚合调用次数、输入 Token（不含缓存）、缓存命中、输出 Token、总 Token 及参考估算 USD（未收录定价的模型清晰标注未计价）。
- **轻量增量扫描与只读保护**：基于文件大小与修改时间缓存解析结果，SQLite 采用只读模式并在 WAL / 锁冲突时自动降级，避免干扰宿主或其他 IDE 进程。

## 数据源说明

插件仅在本地读取以下数据源（可在插件设置中自定义目录路径与刷新间隔）：

| 数据源 | 默认位置 / 获取方式 | 说明 |
| --- | --- | --- |
| Orca 额度与原生聚合 | `<APPDATA>/orca/orca-usage-readings.json` 及 `orca-*-usage.json` | 读取 Codex、Claude、OpenCode、Muse 聚合及额度采样记录 |
| Antigravity 实时额度 | `agy usage --json`（优先）与 `<APPDATA>/orca/agy-sessions/` | 优先通过本机 `agy` CLI 获取实时剩余额度；缺失时回退至本地采样文件，同时扫描会话日志提取 Token |
| Codex 实时日志 | `~/.codex/sessions/` 与 `~/.codex/archived_sessions/` | 增量解析 rollout `.jsonl` 事件以校准当日 Token 统计 |
| Cursor 本地活动与估算 | `~/.cursor/acp-sessions/`、`~/.cursor/chats/`、`~/.cursor/ai-tracking/ai-code-tracking.db` | 只读统计会话与代码追踪记录，并基于本地存储字节数进行上下文 Token 估算 |

> 说明：默认配置会跟随系统环境变量（`APPDATA`、`USERPROFILE` / `HOME`）自动定位目录，也可在 Orca 插件设置中手动指定 `orcaRoot`、`cursorRoot` 与 `pollIntervalSeconds`（默认 60 秒，最小 15 秒）。

## 安装方式

需要 Orca 1.4.300 或更高版本。社区市场收录后，在 Orca 插件市场中选择社区来源，搜索 **Unified Usage**，核对发布者为 `superegokoishi` 后安装。

也可以通过 Orca CLI 直接从 GitHub 安装：

```sh
orca plugin install https://github.com/SuperEgoKoishi/orca-unified-usage
```

由于本插件采用 `trusted-worker` 执行模式（需要读取本机 Orca / Cursor / Codex 数据目录及调用本机 `agy` CLI），首次加载或启用时需按 Orca CLI 提示使用 `--approve <fingerprint>` 确认授权。

## 本地开发与验证

```sh
# 校验插件清单
orca plugin validate .

# 运行单元测试
orca plugin test .

# 检查插件静态配置
orca plugin check .

# 本地热重载调试（Ctrl-C 卸载）
orca plugin dev watch .
```

## 许可协议

本项目基于 [MIT License](./LICENSE) 开源。
