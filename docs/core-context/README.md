# 核心上下文目录（`docs/core-context`）

本目录是《疯狂水世界 · 航行控制台》（`crazywaterworld`）面向 **AI 新对话与开发者二次开发** 的核心上下文总线。每次开启新对话执行开发、排查或迭代任务前，先读本索引，再按任务域按需加载 1–2 篇对应专题文档，即可在极小上下文窗口内准确掌握全局架构、用户操作路径、游戏内行为与安全红线。

---

## 1. 按需加载导航（新对话速读指南）

| 序号 | 文档 | 适用场景（什么时候必读） | 核心图示 |
| --- | --- | --- | --- |
| 01 | [01-system-architecture.md](./01-system-architecture.md) | 改协议、WebSocket、HTTP API、账号会话并发、存储结构、资源更新、UI 框架 | 系统分层总览图、WS 序列号/心跳时序图、`enqueue` vs `interleaveRead` 读写并发时序图、数据目录地图 |
| 02 | [02-user-operations-and-game-mapping.md](./02-user-operations-and-game-mapping.md) | 改页面交互、理解用户按钮/开关对应的真实游戏动作、改登录/抓包/托管交接流程 | 控制台 8 大页签信息架构图、用户操作→API→游戏行为全景映射、三渠道账号接入流程图、人工上号交接时序图 |
| 03 | [03-automation-loop-and-scheduling.md](./03-automation-loop-and-scheduling.md) | 新增/调整挂机任务、改调度顺序、改定时唤醒或开关门控与旧模块接管 | 单轮挂机主循环执行管线图、轮间多时钟与推送唤醒流程图、三层开关门控与接管关系图 |
| 04 | [04-safety-guards-ledger-and-recovery.md](./04-safety-guards-ledger-and-recovery.md) | 涉及钻石/金币/材料/汽油/次数消费、防重发、舰队抢占冲突、断线/顶号自动重连 | 消费护栏与账本两层确认时序图、舰队优先级与桥接流程图、断线/顶号双轨恢复状态机 |
| 05 | [05-gameplay-subsystems-map.md](./05-gameplay-subsystems-map.md) | 修改具体业务玩法（工厂/排产/海商王/城战/万吨/硅矿/联盟/锻造/广告等） | 6 大业务域模块矩阵、4 大复杂子系统决策流程图、改动落点与测试映射速查表 |

---

## 2. 项目一句话定位与全局分层

**项目本质**：面向微信/抖音小游戏及益世界 APP 版《疯狂水世界》的 **协议侧直连挂机工具 + 本地 Web 控制台**（Node.js >= 20.11, ESM, 无浏览器端 React，仅面向 Windows 抓包/桌面运行，macOS 可在已有账号下启动控制台）。

```mermaid
flowchart TB
  subgraph ClientLayer["交互入口层"]
    WebUI["本地网页控制台\nSSR静态HTML(src/ui/*.tsx -> dist) + 原生JS(page.mjs等)"]
    CLI["命令行入口\nsrc/app.mjs / tools/start-console.mjs"]
  end

  subgraph ControlLayer["会话与控制层 (src/server.mjs)"]
    HTTP["HTTP API + SSE 实时日志流"]
    Session["多账号 Session 池\nper-account generation / enqueue 串行队列 / readJob 插队读"]
    Recovery["双轨恢复引擎\n网络退避重连 / 顶号持久等待 / 接管生产同步"]
    Auth["账号与采集\naccounts.mjs / capture.mjs / phone-login.mjs"]
  end

  subgraph EngineLayer["自动化编排与安全护栏层"]
    Loop["主循环与多时钟调度\nloop.mjs / loop-scheduler.mjs / factory-schedule.mjs / reward-schedule.mjs"]
    Policy["开关门控与消费护栏\nautomation-settings.mjs / automation-controls.mjs / automation-policy.mjs"]
    Ledger["持久账本与内存预留\nusage-ledger.mjs / spend-evidence.mjs / order+gold+fleet-reservations"]
    Fleet["舰队优先级与核销\nfleet-availability.mjs / fleet-settlement.mjs / fleet-maintenance.mjs"]
  end

  subgraph DomainLayer["玩法业务模块层 (6大域)"]
    Base["基地与排产\nworld / base-automation / production-optimizer / farm / cargo / boats / fishing"]
    Growth["养成体系\nheroes / antique-upgrade / equipment-forge / museum / pet-breeding"]
    WorldWar["世界与挑战\ncity-war / treasure-loot / world-boss / pirates / stages / trials / challenge-automation"]
    Alliance["联盟与硅矿\nalliance-automation / guild-ships / guild-forts / alliance-radar / silicon-mining"]
    Event["日常与活动\ndailies / claim-rewards / merchant-* / seasonal-activities / hero-raid / ad-*"]
    Tools["总览与工具\nworld-overview / activity-statistics / activity-rankings / gift-codes"]
  end

  subgraph ProtocolLayer["协议与资源底座层"]
    WS["GameClient (src/client.mjs)\nWebSocket + Seq/Ack/Nack + 心跳时钟 + interleaveRead"]
    Codec["协议编解码\nproto.mjs(加载游戏game.js) + codec.mjs + frame-header.mjs + lz4.mjs"]
    Config["配置与热更\nconfig.mjs + resource-updater.mjs(30min CDN检查) + art-thumbs.mjs"]
    Store["本地原子存储\njson-store.mjs -> data/*.json & work/*"]
  end

  WebUI <-->|"HTTP JSON + SSE"| HTTP
  CLI --> ControlLayer
  CLI --> EngineLayer
  HTTP --> Session
  Session --> Recovery
  Session --> Loop
  Session --> DomainLayer
  Loop --> Policy
  Loop --> Fleet
  Loop --> DomainLayer
  DomainLayer --> Policy
  Policy --> Ledger
  DomainLayer --> WS
  WS <--> Codec
  Codec <-->|"WSS 二进制帧"| GameServer(("《疯狂水世界》游戏网关"))
  DomainLayer --> Config
  Ledger --> Store
  Auth --> Store
```

---

## 3. 二次开发十大架构铁律（不可违背的红线）

1. **单账号写操作绝对串行**：同账号所有手动写操作、自动挂机轮次、推送触发的核销/领奖，必须经过 `server.mjs` 的 `enqueue(session, ...)`；新增写路由必须接入 `enqueue` 并在 `operation-labels.mjs` 登记中文名。
2. **只读插队通道边界**：挂机一轮可持续 1 分钟以上，新增只读接口使用 `readJob` / `progressionJob(..., { read: true })`，经 `GameClient.interleaveRead` 插在两次请求之间。因 `PromptResponse` 无请求 ID，绝不允许在途请求重叠，且该通道严禁包含任何写操作。
3. **先探、再算、发送前复查**：所有自动化动作遵守 `survey -> plan -> 发送前复查开关/连接/generation -> send`。等待期间若暂停、切号或关开关，必须放弃发送并释放预留。
4. **消费先占票据、未知绝不重发**：资源/钻石/次数/舰队消费发送前通过 `guard.before` / `ledger.reserve` 占用预算与 `uniqueKey`；明确未发送或被拒才 `cancel`；超时或结果不明保持 `pending`，必须靠服务端业务证据 + 完整库存结算，绝不因超时或余额净降盲目重试。
5. **默认保守消费**：钻石总开关默认 `false`（日预算默认 2000，0 禁花）；海商王走商和升级默认开启，使用及购买指针需单独开启。风采投票、罗盘用券、广告任务、赛季宝箱等消费动作默认 `false`，不把活动一概当作免费领奖。
6. **大整数防精度丢失**：未安装 Long 库，protobuf int64 常为 `{ low, high, unsigned }`。普通数值用 `client.mjs` 的 `toNumber`；UID/角色ID/活动ID 必须用 `exactAutomationId` / `automationWireId` 保持精确字符串或高低 32 位。
7. **时间与换日基准**：业务时间统一使用服务器校正时钟 `Date.now() + (client.serverClockOffsetMs ?? 0)`；日计数重置按 **北京时间（UTC+8）00:00**。
8. **前端无浏览器端 React**：`src/ui/*.tsx` 仅构建为服务端静态 HTML 渲染函数（`src/ui/dist/console.mjs`），交互全由原生 JS（`page.mjs`、`settings-ui.js` 等）完成；改 `.tsx` 或 `theme.css` 后必须执行 `npm run build:ui` 并提交 `src/ui/dist/`。
9. **协议与配置以真实缓存为准**：绝不凭名称猜测协议字段，用 `tools/describe.mjs` / `tools/ctx.mjs` 核对真实 `protocol[name]`；离线测试用 `tools/fixtures/declared-protocol.mjs`，绝不用真实账号跑回归。
10. **两代开关共存不双跑**：旧 `schedule.*` 与新详细模块并存，详细模块开启时经 `takeoverReason` 自动接管，关闭后平滑恢复旧规则；新增默认值不得覆盖旧账号已保存的显式 `true/false`。

---

## 4. 快速开发接线清单

- **新增自动任务**：
  1. `src/automation.mjs` 登记任务名/分组/默认值；
  2. `src/automation-settings.mjs` 增加配置 schema、默认值、校验与版本迁移；
  3. `src/automation-controls.mjs` 声明 UI 控制字段、门控 `gates` 与挂机入口，`src/settings-ui.js` 补配置细项；
  4. `src/automation-policy.mjs` 接入 `nativePreferenceEnabled` / 预算 / 预留策略；
  5. `src/loop.mjs` 接入执行、报告与 `reward-schedule`；
  6. 若有新 HTTP 路由：`src/server.mjs`（写用 `enqueue`，读用 `readJob`）+ `src/operation-labels.mjs`；
  7. 补离线/核心自测并登记到 `package.json`（及 `tools/selftest-offline.mjs`），同步更新 `README.md` / `CHANGELOG.md` / `docs/console-guide.md`。
- **常用验证命令**：
  - `npm run build:ui`（改动 `src/ui/*.tsx` 或 `theme.css` 后必跑）
  - `npm run test:offline`（无需本机微信游戏协议包的核心离线回归 + 类型检查）
  - `npm test`（全量：构建 + 类型检查 + 存储/护栏/调度 + `test:config` + `test:core` + `test:progression` + `test:production` + `test:extra`）
  - `git diff --check`（格式检查）
