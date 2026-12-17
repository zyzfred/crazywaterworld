# 01 · 系统架构、协议通信与数据持久化

本文档说明《疯狂水世界 · 航行控制台》的底层技术骨架：进程入口、协议编解码、WebSocket 可靠传输、多账号并发模型、静态 SSR 控制台结构，以及本地持久化与 CDN 资源热更新机制。

---

## 1. 运行入口与模式总览

| 入口 | 命令 | 默认端口 | 说明 |
| --- | --- | --- | --- |
| 控制台（开发/通用） | `npm start` (`node src/app.mjs`) | `17321` | `prestart` 先构建 UI，再启动本地控制台并默认自动打开浏览器（`CW_NO_BROWSER=1` 禁用） |
| 控制台（用户快捷入口） | `.\start-console.cmd` (`node tools/start-console.mjs`) | `17323` | 不自动开浏览器，TTY 下用 `console-output.mjs` 固定顶部地址栏、下方滚动实时业务日志；支持 `url` / `status` / `recover` 子命令 |
| CLI 无界面模式 | `node src/app.mjs <subcmd>` | 无 | 本地只读：`accounts`、`actions`、`config [表名]`；连服：`connect`、`probe`、`state`、`worlds`、`world`、`tasks`、`dailies`、`heroes`、`stages`、`field`、`loot`、`loop`、`act`（写操作需 `--yes` 或 `CW_ALLOW_MUTATE=1`） |

> 安全边界：HTTP 服务仅监听 `127.0.0.1`，无鉴权；关闭浏览器标签页不会停止后台 `loop.job`，后台状态和最近 400 条日志会通过 SSE 重连回放。

---

## 2. WebSocket 协议栈、序列号与心跳机制

核心文件：`src/client.mjs`、`src/codec.mjs`、`src/frame-header.mjs`、`src/lz4.mjs`、`src/proto.mjs`、`src/protocol-source.mjs`。

- **协议加载**：仓库不自带 `.proto`。`proto.mjs` 执行本机游戏客户端 `game.js` 提取 `protobufjs` 编解码器；查找优先级：`CW_PROTO_BUNDLE` → 微信缓存最高版本 `_src_chunks_.wxapkg` → `work/extracted/`。
- **旧包兼容**：没有消息定义时，仅对 `SCTierTaskUpdate` 和 `SCTradeOpen` 两个独立通知保留序号、确认并按消息名提示一次，不结束待处理的业务请求。任务及贸易状态分别由 `DailyTaskInfo`、`TradeInfo`、`TradeTask` 主动读取。协议包有定义时正常解析，其他未知类型仍会断开。
- **帧格式**：自定义二进制帧头（`frame-header.mjs`）+ 可选 LZ4 压缩（`lz4.mjs`）+ Protobuf payload（`codec.mjs`）。
- **两类业务发送方式**：
  - `client.request(name, body, responseName, timeout)`：有明确 `*Response`（或回包名数组如 `['GotRewardResponse', 'OkResponse']`）的请求；收到 `PromptResponse` 时立即按发送顺序归因拒绝。
  - `client.sendWatch(name, body, { window: 350 })`：服务端成功时静默、仅失败时推 `PromptResponse` 的请求；在观察窗口内无 `PromptResponse` 只代表「已发送」，**不能等价于业务已确认成功**。

```mermaid
sequenceDiagram
  autonumber
  participant Caller as 调用方 (loop / server)
  participant Client as GameClient (client.mjs)
  participant Codec as Codec + Proto (codec.mjs)
  participant GW as 游戏网关 (WSS)

  Caller->>Client: connect(loginBody)
  Client->>Codec: encode("LoginRequest", randSeq, loginBody)
  Client->>GW: 发送二进制登录帧 (超时 15s)
  GW-->>Client: LoginResponse (result=0, initSeqNo, playerInfo)
  Note over Client: 初始化 sendSeqNo = initSeqNo\n启动 1s tickTimer，立即发送首次 PingRequest

  loop 心跳与时钟校正 (每1s tick检查)
    Client->>GW: PingRequest (seq=0, clientTimestamp)
    GW-->>Client: PingResponse (echo clientTimestamp, serverTimestamp)
    Note over Client: 平滑计算 latencyMs\n更新 serverClockOffsetMs\n连续 3 次 10s 无应答 -> failConnection("heartbeat-timeout")
  end

  Caller->>Client: request("XxxRequest", body, "XxxResponse")
  Client->>Client: 检查 readGate (若被插队读阻塞则等待放行)
  Client->>GW: 发送递增 sendSeqNo 帧
  alt 正常业务回包
    GW-->>Client: XxxResponse (seq = recvSeqNo + 1)
    Client->>Client: handleSeqNo() 校验连续 -> 1s 延迟合并发 Ack(seqNo)
    Client-->>Caller: resolve(body)
  else 服务端业务拒绝
    GW-->>Client: PromptResponse (无请求ID)
    Client->>Client: attributePrompt() 按 sendOrder 归因给最早待决请求/watcher\n(NO_GUILD 仅匹配联盟成员请求)
    Client-->>Caller: reject(Error with prompt)
  else 序号断层 (gap)
    GW-->>Client: 跳跃序号帧
    Client->>GW: 立即发 Nack(recvSeqNo)，每秒重试最多 3 次
    Note over Client: 仍未补齐或收到 ResendFailed -> failConnection("sequence-gap")
  else 异地顶号
    GW-->>Client: SCChannelExpired
    Client->>Client: emit("fatal", "SCChannelExpired") -> failConnection("kicked")
  end
```

---

## 3. 多账号会话并发模型：`enqueue` vs `readJob / interleaveRead`

`src/server.mjs` 为每个账号维护独立的 `session` 对象（`sessions: Map<accountId, Session>`），通过 `generation` 代数防止旧会话回调污染新连接。

关键痛点：自动挂机跑完一轮可能耗时 **60 秒以上**，整个主轮持有 `session.queueTail`。如果网页此时点开总览/地图/库存/活动预览，普通排队会卡死 1 分钟。同时，因为游戏协议的 `PromptResponse` **没有请求 ID**，绝不能让两个请求同时在途。

解决方案：**写串行 + 读安全插队（`interleaveRead`）**。

```mermaid
sequenceDiagram
  autonumber
  participant UI as 网页只读查询 (GET /api/overview 等)
  participant WriteUI as 网页手动写操作 (POST /api/world/run 等)
  participant Server as server.mjs (Session Queue)
  participant Client as GameClient (readGate)
  participant Loop as 后台挂机主轮 (持有 queueTail)
  participant GW as 游戏网关

  Note over Loop,Server: 挂机主轮通过 enqueue() 占用 session.queueTail
  Loop->>Client: request(Req_A)
  Client->>GW: Req_A (in-flight)

  par 网页发起只读请求
    UI->>Server: GET /api/world/overview
    Server->>Server: readJob() 检查: 队列忙 & 已连接 & 非同步中
    Server->>Client: client.interleaveRead(work)
    Note over Client: 建立 readGate 栅栏，拦截新的普通请求\n轮询等待 pending=0 && watchers=0 (上限20s)
  and 网页发起手动写操作
    WriteUI->>Server: POST /api/world/order/submit
    Server->>Server: enqueue() 追加到 session.queueTail 末尾等待
  end

  GW-->>Client: Resp_A
  Client-->>Loop: resolve(Resp_A)
  Loop->>Client: request(Req_B)
  Note over Client: heldByRead()=true (不在 readScope 内)\nReq_B 挂起等待 readGate 释放

  Note over Client: 在途清零 -> 在 AsyncLocalStorage(readScope) 内执行只读 work
  Client->>GW: ReadReq_1 (不拦截 readScope 内部)
  GW-->>Client: ReadResp_1
  Client-->>UI: 返回只读 JSON，释放 readGate

  Note over Client: readGate 打开，Req_B 自动恢复发送
  Client->>GW: Req_B
  GW-->>Client: Resp_B
  Loop-->>Server: 本轮结束，释放 queueTail
  Server->>Client: 执行排队的 POST /api/world/order/submit (发送前复查 generation 与开关)
```

> **重要例外**：当 `session.connecting`、`session.syncingProduction` 或 `session.productionSyncRequired` 为真时，`readJob` **不会插队**，而是回退到 `enqueue` 排队，防止在接管同步完成前读出脏状态或触发隐式登录。

---

## 4. 静态 SSR 控制台架构（无浏览器端 React）

核心文件：`src/page.mjs`、`src/ui/*.tsx`、`src/ui/theme.css`、`src/console.css`、`src/settings.css` 及各原生 JS 模块。

```mermaid
flowchart LR
  TSX["src/ui/*.tsx\n(React + shadcn/ui new-york-v4 样式)"] -->|"esbuild (npm run build:ui)"| DistJS["src/ui/dist/console.mjs\n(服务端 renderToStaticMarkup)"]
  ThemeCSS["src/ui/theme.css\n(@layer components / utilities)"] -->|"tailwindcss --minify"| DistCSS["src/ui/dist/theme.css"]

  DistJS --> PageMjs["src/page.mjs\n模块加载时一次性拼装完整 PAGE 字符串"]
  DistCSS --> PageMjs
  PageCSS["console.css + settings.css\n(@layer page 仅管布局间距)"] --> PageMjs
  VanillaJS["原生浏览器脚本\nsettings-ui.js / ui/progression.js / ui/activities.js\nworld-map-ui.js / production-planning-ui.js\ninventory-ui.js / gift-codes-ui.js / phone-login-ui.js\nactivity-rankings-ui.js / activity-statistics-ui.js / help-tips.js"] --> PageMjs

  PageMjs -->|"GET /"| Browser["浏览器\n零运行时 React，全原生 DOM + EventSource(/api/events)"]
```

- **构建注意**：修改 `src/ui/*.tsx` 或 `src/ui/theme.css` 必须运行 `npm run build:ui`；修改 `src/page.mjs` 或内联脚本后需重启控制台进程（`PAGE` 在模块加载时生成）。
- **样式层顺序**：`properties, theme, base, components, page, utilities`；动态创建的原生元素（`<input>`, `<select>`, `<button>` 或 `<template id="ui-*">` 克隆）自动继承组件层样式。

---

## 5. 本地数据持久化与远程资源热更新

所有 JSON 读写统一经 `src/json-store.mjs` 的 `withFileLock` + `atomicJson`（同目录临时文件 + rename + 跨进程锁文件）完成，防止并发写入或异常断电损坏文件。

| 路径 | 职责与内容 | 生命周期 / 注意事项 |
| --- | --- | --- |
| `data/accounts.json` | 账号列表、当前激活账号 `activeId`、登录凭证、最近登录角色摘要、暂停/托管状态 | 含敏感登录凭证，严禁提交/外发；导出配置不含此文件 |
| `data/automation-settings.json` | 每账号详细挂机配置、显式版本迁移（`automation-settings.mjs`） | 配置导出仅含此内容，兼容旧 `crazywaterword-automation` 格式 |
| `data/automation-usage.json` | 持久用量账本（`usage-ledger.mjs`）：每日 `counters`、`confirmed`、`pending` 与跨日保留的防重 `keys` | 按北京时间零点换日；重启/保存/导入绝不清零 |
| `data/capture-session.json` | 抓包阶段与 Windows 系统代理/证书变更恢复记录（`capture-recovery.mjs`） | 异常退出后启动自检与 `recover` 命令依赖此文件 |
| `data/ewan-device.json` | 益世界 APP 登录自动生成或导入的设备档案（`di` / `deviceCode` / `oi`） | 首次 APP 登录生成并长期复用 |
| `data/gameplay-evidence.log` (+ `.1`) | `gameplay-evidence.mjs` 单独保留派遣帧类型、拦截、拒绝码、日常任务和两项领奖计数、硅矿每队选位依据及占位确认，不写目标、原始提示或账号凭证 | 每份最多 5 MiB，同值状态与同类拦截每五分钟至多一条，派遣帧不合并 |
| `data/protocol.log` (+ `.1`) | 原始协议帧与诊断日志（默认 5 MB 轮转，`CW_PROTOCOL_LOG_MAX_BYTES` 可调） | `CW_DEBUG=1` 时同步输出终端 |
| `data/merchant-journal-*.json` / `gift-codes-*.json` / `activity-catalog-*.json` / `factory-report-*.json` | 按账号分文件存储的海商王成交日志、礼包兑换记录、活动期次历史、工厂核对摘要 | 随业务运行自动维护 |
| `work/cdn/resources/` | `resource-updater.mjs` 从游戏 CDN 拉取并校验的配置表与世界地图快照 | 启动时及每 30 分钟检查，原子切换；挂机本轮保留旧快照、下轮生效 |
| `work/extracted/` / `work/art/` | 本机协议包解包备份、本地配置备份、UI 单图缩略图缓存（`art-thumbs.mjs`） | `npm run sync-config` / `npm run sync-art` 维护 |

使用 `CW_RESOURCE_APP_VERSION` 指定要同步的客户端版本。同步成功后，启动时默认沿用已启用快照的客户端版本，首次同步才使用内置默认值。世界地图按 `WorldScenarioCfg.map` 下载，按场景编号校验和保存，因此多个场景可以复用同一份地图资源。
