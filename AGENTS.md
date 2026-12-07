# AGENTS.md

本文件面向所有 AI Coding Agent 与协作者，提供快速建立上下文的统一入口。

## 核心上下文目录（所有开发任务必读）

**`docs/core-context/` 为本仓库所有开发任务的核心上下文目录。**

每次开启新对话开展二次开发、缺陷排查、架构调整或功能迭代时，请优先阅读 `docs/core-context/README.md`，并根据当前任务领域按需加载对应文档（保持上下文精炼、准确）：

| 文档 | 内容与适用场景 |
| --- | --- |
| `docs/core-context/README.md` | 核心上下文总入口、全局分层总览图、十大架构铁律、新增功能接线清单 |
| `docs/core-context/01-system-architecture.md` | 运行入口、WebSocket 帧编解码/序列号/心跳、`enqueue` 与 `interleaveRead` 并发总线、静态 SSR 前端、本地原子存储与 CDN 资源热更 |
| `docs/core-context/02-user-operations-and-game-mapping.md` | 控制台 8 大导航页签与 6 子页签、用户操作→HTTP API→游戏内实际行为映射、三渠道登录/抓包与人工上号交接时序 |
| `docs/core-context/03-automation-loop-and-scheduling.md` | `runLoop` 单轮 12 阶段管线、轮间多时钟睡眠与实时推送唤醒、三层开关门控及新旧模块接管规则 |
| `docs/core-context/04-safety-guards-ledger-and-recovery.md` | 消费护栏与持久账本两层结算、舰队统一调度优先级与桥接、普通断网 vs 顶号双轨自动恢复状态机 |
| `docs/core-context/05-gameplay-subsystems-map.md` | 6 大业务域模块源码索引、工厂联合排产/海商王/城战/广告四大复杂决策流、改动落点与必跑测试映射表 |

## 开发与维护约定

1. 详细的命令清单、数据与验证约定、测试分组见 `CLAUDE.md`。
2. 严守 `docs/core-context/README.md` 中的十大架构铁律（单账号写串行、只读插队边界、先探再算发送前复查、消费先占票据未知绝不重发、不以真实账号跑回归等）。
3. 当二次开发改变了系统架构、用户操作流、挂机调度顺序、安全护栏或核心子系统逻辑时，应同步更新 `docs/core-context/` 下对应文档，确保后续对话始终基于准确上下文工作。
