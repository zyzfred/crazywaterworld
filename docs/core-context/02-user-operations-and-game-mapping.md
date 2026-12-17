# 02 · 用户视角操作流与游戏内行为映射

本文档从 **最终用户的真实操作视角** 出发，完整映射「用户在网页控制台点了什么 → 触发哪条 HTTP 接口 → 后端做了什么校验/排队 → 在《疯狂水世界》游戏内实际发生了什么行为」，帮助二次开发时准确对齐产品预期与交互边界。

手机竖屏 H5 使用独立的本地演示数据。首页按角色和任务展示最近成果、当前状态和计时。点「调整」打开共用采集面板，登录时缓存容量，手动刷新并保存后重算采集线。托管页默认展示已开启任务，八类导航按需查看。首页和托管页共用搜索。手动上号需等待释放连接，交还后重新同步。移动版流程见[设计规范](../../mobile-h5/design.md)与[功能入口对照](../../mobile-h5/功能入口对照.md)。

---

## 1. 控制台页面信息架构（8 大页签 + 6 个子页签）

```mermaid
flowchart LR
  Header["顶部常驻栏 (chrome)\n状态徽章 · 账号切换 · 连接/断开 · 暂停/恢复托管 · 实时日志抽屉"]

  Header --> T1["1. 总览 (overview)"]
  Header --> T2["2. 挂机 (idle)"]
  Header --> T3["3. 游戏配置 (settings)"]
  Header --> T4["4. 建筑一览 (manual)"]
  Header --> T5["5. 挑战 (stages)"]
  Header --> T6["6. 资源与玩法 (resources)"]
  Header --> T7["7. 账号 (account)"]
  Header --> T8["8. 登录设置 (login-settings)"]

  T1 --> T1a["运行概览 (只读进度/条件/受限筛查)"]
  T1 --> T1b["活动统计 (只读档位核对)"]
  T1 --> T1c["活动排行榜 (只读分页)"]
  T1 --> T1d["世界概览 (只读SVG地图·舰队·城战·货轮·汽油)"]

  T2 --> T2a["定时挂机控制 (轮数0=持续 / 间隔秒 / 启停)"]
  T2 --> T2b["模块总开关卡片 (基地/世界/英雄/日常与活动 + 跳转配置)"]

  T3 --> T3a["4大分类表单 (基地/世界/英雄/日常与活动)\n0.6s防抖自动保存 · 导入/导出"]
  T3 --> T3b["只读执行预览 (13种范围 · 读真状态不写资源)"]

  T4 --> T4a["海面状态与手动经营 (收成品/竣工/交单/排产/升级一轮)"]
  T4 --> T4b["需求联合排产 (只读计算最优齐套排程)"]
  T4 --> T4c["资源田查看"]

  T5 --> T5a["主线/闯关 手动连续挑战"]
  T5 --> T5b["试炼副本 单次/连续挑战/扫荡"]
  T5 --> T5c["海盗首杀 手动连续推进"]
  T5 --> T5d["远征 选人 / 单关预案与执行 / 增益"]

  T6 --> R1["日常 (探测/一键完成/单项)"]
  T6 --> R2["联盟 (福利/求助/科技/单次互助)"]
  T6 --> R3["仓库 (分类库存与搜索)"]
  T6 --> R4["英雄与装备 (养成/任命/穿戴强化/制造/推荐阵容/舰队编队)"]
  T6 --> R5["活动 (周期与限时详情 · 不差钱/超凡英雄/海商王配置 · 手动单步)"]
  T6 --> R6["礼包兑换 (多账号批量选码兑换与历史)"]

  T7 --> T7a["账号列表·导出·角色资源·凭证·区服切换"]
  T7 --> T7b["APP 账号登录 (益世界 密码/短信 -> 选角色保存)"]
  T7 --> T7c["微信/抖音桌面客户端抓包采集 + 残留恢复"]

  T8 --> T8a["顶号自动重连开关 · 基础间隔/抖动 · 深夜空窗期 · 最大重试"]
```

---

## 2. 用户操作 → HTTP API → 游戏内实际行为全景映射

### 2.1 连接、托管与账号操作

| 用户操作位置与动作 | HTTP API | 后端执行逻辑 | 游戏内实际行为 / 影响 |
| --- | --- | --- | --- |
| 顶部选择「当前账号」 | `POST /api/accounts/active` + 重连 `/api/events?account=` | 切换前端关注账号，不影响其他账号后台挂机 | 无游戏发包 |
| 点击「连接」 | `POST /api/connect` | 建立 WSS 并发 `LoginRequest`；若 `productionSyncRequired` 则先自动同步工厂/农田/锻造/库存 | **登录游戏网关（可能把手机/PC游戏客户端顶下线）**，同步角色基础信息与活动推送 |
| 点击「断开」 | `POST /api/disconnect` | 停止该账号挂机、取消自动重连、关闭 WSS | 角色在游戏内下线，不再维持心跳 |
| 点击「暂停托管」/「恢复托管」 | `POST /api/accounts/pause` | 暂停：停挂机、停手动推进、断开连接、标记 `productionSyncRequired=true`；恢复：解除暂停（需用户再点连接/挂机） | 释放登录占用供玩家自己上号玩；下次接管前自动重读基地状态对齐手工改动 |
| 账号页 → 切换/进入区服 | `POST /api/worlds/enter` | 用目标 `worldId` 重新登录游戏网关 | **切换账号所在服务器**；若目标区服无角色，游戏服务端会**新建角色** |

### 2.2 挂机与配置操作

| 用户操作位置与动作 | HTTP API | 后端执行逻辑 | 游戏内实际行为 / 影响 |
| --- | --- | --- | --- |
| 挂机页 → 拨动模块开关 | `POST /api/loop/control` / `POST /api/loop/task` | 写入 `automation-settings.json`，触发 `automationSettingsChanged` 唤醒调度器 | 无即时发包；若正在挂机，下一检查点按新开关生效；关闭总开关保留细项 |
| 挂机页 →「开始挂机」 | `POST /api/loop/start` | 按需先连接+接管同步，重置本轮挑战失败计数，启动后台 `runLoop`（轮数 `0` 持续运行，关闭网页不停） | 按开关周期性执行领奖、日常、基地经营、养成、舰队出征等全套游戏行为 |
| 挂机页 →「暂停挂机」 | `POST /api/loop/stop` | `abort` 外层 `controller`，取消重连等待，保持连接不断开 | 立即停止后续协议发送（已发出的单条请求等待结果/核对，不强行丢账） |
| 游戏配置 → 修改任意项 | `POST /api/settings`（0.6s防抖） | 校验字段与 revision，原子写盘，**不启动挂机** | 无游戏发包；挂机运行中即时采用新策略/预算/保留量 |
| 游戏配置 →「只读预览」 | `POST /api/settings/preview` | 经 `readJob` 读取真实状态，运行规划器返回计划与阻塞原因（`runtime` 无需连接） | **仅发只读查询协议**，绝不消耗资源或改变游戏进度 |

### 2.3 手动玩法操作（建筑 / 挑战 / 资源与玩法）

| 用户操作位置与动作 | HTTP API | 后端执行逻辑 | 游戏内实际行为 / 影响 |
| --- | --- | --- | --- |
| 建筑一览 →「执行一轮」 | `POST /api/world/run` | 经 `enqueue` 执行单轮海面经营（遵守页内本次加速器/拒单开关） | 游戏内依次：收工厂成品 → 建筑竣工 → 交居民单 → 缺口排产 → 余料建造/升级 |
| 建筑一览 → 居民单「提交/换单」 | `POST /api/world/order/submit` / `reroll` | 经 `enqueue` + 材料预留保护执行单张居民订单操作 | 游戏内交付对应居民订单领经验金币，或协商/拒单重刷该槽位 |
| 建筑一览 →「计算联合排产」 | `POST /api/world/production-plan` | 经 `readJob` 读取全库存/队列/所有启用需求，运行分层优化器（`production-optimizer.mjs`） | **纯只读计算**，展示各优先级需求齐套时间与逐批投料建议，不自动下单 |
| 挑战页 → 远征 | `GET /api/expedition`、`POST /api/expedition/step` | 开局由玩家确认 10 人。预案只读，执行时重新比对预案，经账号队列换装布阵、挑战一次、回读进度并选增益。 | 换装范围为本轮英雄及仓库中的现有物品。若挑战或选增益结果未知，通过「核对上次结果」继续查询，不重复提交。 |
| 挑战页 → 主线/试炼/海盗推进 | `POST /api/stages/start`、`POST /api/trials/start`、`POST /api/pirates/advance/start` | 独立后台任务经 `enqueue` 串行推进；主线/试炼共用 5s 节拍；手动失败上限独立于挂机 | 游戏内连续打主线/试炼关卡或派舰队打下一级海盗首杀，遇连续战败达上限自动停 |
| 挑战页 → 跨服积分赛 | `GET /api/league`、`POST /api/league/formation`、`/preview`、`/fight`、`/ticket`、`/settings` | 赛况和可能初始化分组的请求经账号队列，阵容回读和战报独立核对，购券每次一张 | 编辑攻守共用阵容和顺序、预览逐队对位、手动挑战和购买、设置周日排名目标 |
| 挑战页 → 试炼「挑战一次/扫荡」 | `POST /api/trials/challenge`、`POST /api/trials/sweep` | 检查未在连续推关中，经 `enqueue` 执行单次挑战或免费/免广/钻石扫荡 | 游戏内消耗对应试炼次数或钻石进行扫荡/挑战 |
| 资源→日常 →「探测/一键完成/单项」 | `GET /api/dailies`、`POST /api/dailies/run` / `single` | 探测可做项；执行时遵守「允许花钻石」勾选 | 游戏内完成免费招募、点金、竞技场、折扣店等日常任务并领活跃宝箱 |
| 资源→联盟→盟主 | `GET/POST /api/guild/leader` | 只读席位、成员和候补。职级推送或刷新名单确认本号重新成为 R5 后清除上次失权提示，轮换需手动开启。仅盟主可授权轮换、指定指挥或转让。R4 可在确认后发联盟聊天提名。非盟主手动申请 R5 时各发送一次联盟消息和现任盟主私聊，随后只查询身份。详情见[操作指南](../console-guide.md#盟主与副盟主轮换)。 |
| 资源→联盟 → 福利/求助/科技/单次互助 | `POST /api/guild/welfare`、`aid/claim`、`tech/upgrade`、`mutual/start` | 单次互助按预设周期检查并向选定盟友赠料/求助，跨日或断开停止 | 游戏内领联盟福利、收求助物资、升1级科技、循环互助刷贡献 |
| 资源→英雄与装备 → 养成/任命/装备/阵容/编队 | `POST /api/heroes/run`、`appointments/run`、`equipment/wear\|enhance`、`equipment/crafting/*`、`lineups/apply`、`fleets/formation` | 先按游戏红点/攻略/状态核对，再串行发送 | 游戏内给英雄升级/升星/升技能、自动职位任命、穿戴/强化/制作装备、套用推荐阵容、初始化空舰队编队 |
| 资源→活动 → 不差钱/超凡英雄/海商王/通用活动 | `POST /api/{week-order,hero-raid,merchant,activities}/settings`、`POST /api/activities/run`、`week-order/submit\|buy`、`merchant/step` | 活动配置支持未开放时预配置；单次执行共用持久防重账本 | 游戏内提交/买料完成不差钱订单、海商王单步交易、领取对应周期/限时活动奖励 |
| 资源→活动→在线福利 | `GET /api/activities`、`POST /api/activities/run` | 只读显示已领数、当前档奖励及倒计时。自动和手动按账号排队并回读确认 | 对应主界面「在线福利」的七档宝箱，与城战在线奖励、VIP 礼包分别控制 |
| 资源→礼包兑换 →「开始兑换」 | `POST /api/gift-codes/redeem` | 多账号各自排队、发送跨账号严格串行；未连账号自动登录；限频同批全停 | 游戏内批量兑换礼包码，奖励发往邮箱/背包 |

---

## 3. 三渠道账号接入与采集异常恢复流

```mermaid
flowchart TD
  Start["用户在「账号」页添加账号"] --> Channel{"选择账号渠道"}

  Channel -->|"电脑微信 / 电脑抖音"| CapStart["POST /api/capture/start\n写入 data/capture-session.json"]
  CapStart --> Proxy["src/platform/ 临时安装用户测试CA\n+ 备份并开启系统代理\n+ 启动本地 MITM 监听"]
  Proxy --> UserLaunch["用户在PC微信/抖音重新打开《疯狂水世界》"]
  UserLaunch --> Sniff["capture.mjs 拦截登录 WSS 握手\n提取 gateway URL + LoginRequest 凭证"]
  Sniff --> CapCleanup["自动还原系统代理 + 移除临时CA\n清理 capture-session.json"]
  CapCleanup --> VerifySave["校验角色信息并写入 data/accounts.json"]

  CapStart -. "异常崩溃/断电残留" .-> Recover["下次启动自检提示\n账号页点「恢复上次采集残留」\n或运行 start-console.cmd recover"]
  Recover --> CapCleanup

  Channel -->|"益世界 APP 账号"| Device["检查/自动生成 data/ewan-device.json\n(支持高级选项导入已有设备档案)"]
  Device --> LoginMethod{"登录方式"}
  LoginMethod -->|"账号密码"| PwLogin["POST /api/accounts/phone-login\n初始化 SDK + 校验密码"]
  LoginMethod -->|"短信验证码"| SmsSend["POST /api/accounts/phone-login/send-code\n(60s冷却) -> 输入验证码登录"]
  PwLogin --> FetchRoles["短暂登录游戏读取该APP账号下全部区服角色\n(待保存凭证在内存保留10分钟)"]
  SmsSend --> FetchRoles
  FetchRoles --> PickRole["用户勾选目标区服角色\nPOST /api/accounts/phone-login/save"]
  PickRole --> VerifySave
```

---

## 4. 玩家人工上号与工具接管交接流程

当用户需要自己打开游戏客户端手动操作（例如手打活动、手动调排产、改农田）时，推荐的**标准托管交接协议**与**异常顶号接管流程**如下：

```mermaid
sequenceDiagram
  autonumber
  actor Player as 玩家
  participant UI as 网页控制台
  participant Server as server.mjs
  participant Sync as manual-production-sync & manual-forge-sync
  participant Game as 游戏服务器

  rect rgb(235, 245, 255)
    Note over Player,Game: 路径 A：规范人工介入（推荐）
    Player->>UI: 点击「暂停托管」
    UI->>Server: POST /api/accounts/pause (paused=true)
    Server->>Server: 停挂机/推关、断开 WSS、generation++\n标记 productionSyncRequired = true
    Player->>Game: 自行登录游戏客户端手动操作（生产/收货/改种/锻造等）
    Player->>Game: 退出游戏客户端
    Player->>UI: 点击「恢复托管」-> 再点「连接」或「开始挂机」
  end

  rect rgb(255, 243, 230)
    Note over Player,Game: 路径 B：直接顶号（开启自动重连）
    Player->>Game: 直接在手机/PC打开游戏
    Game-->>Server: 推送 SCChannelExpired（连接被顶掉）
    Server->>Server: 标记 productionSyncRequired = true & loginBlocked = true\n进入持久 loginRecovery 等待（常规/深夜间隔+抖动）
    Note over Server: 等待计时到期 -> 自动发起连接
  end

  Note over Server,Sync: 接管前强制生产状态同步（路径 A/B 汇合）
  Server->>Game: 建立新 WSS 连接并 LoginRequest
  Server->>Sync: syncingProduction = true（阻塞所有写路由，界面显示“正在同步生产状态”）
  Sync->>Game: 读取完整工厂、农田、装备厂、装备、材料与金币库存
  alt 同步成功
    Sync->>Sync: 归档已无法核对的旧普通排产/播种/锻造工厂锁\n保留旧未知消费记录与预算（不记成功、不退预算）
    Server->>Server: productionSyncRequired = false\n恢复挂机（按当前最新游戏状态重新规划）
  else 同步读取失败
    Sync->>Server: 保留所有旧记录，继续暂缓写入，待下次重试
  end
```

### 每日任务里的军备竞赛

「资源与玩法 → 日常 → 军备竞赛」分别读取 `GET /api/military/settings`（离线周计划）和 `GET /api/military`（本组实时预估）。点名次可预选本期目标，明确保存后生效。保存使用账号配置版本，沿用全局钻石开关、保留余额、每日限额和加速器保留个数。按期授权的加速器、钻石和普通材料上限在换日或换场后失效；空白材料上限表示允许使用可用库存。旧账号沿用原有军备领奖开关。

## 每日任务模式

每日模式开关放在挂机页，细项位于日常与活动。配置预览读取草稿，挂机只用生效配置。总览按 dailyMode 子项展示状态，旧任务不重复接管。手动日常的单项报价不能自动延伸到刷新后的商品。

## 世界资源与每日广告

「游戏配置 → 世界 → 世界资源」按账号保存三类顺序和汽油保留量。「挂机 → 世界」单独控制是否占地。「预览」使用 `POST /api/settings/preview` 的 `worldFields`、`fleetStation` 分类，只读下一步和最近驻点。每日模式可单独设置两种广告招募、试炼免费及广告扫荡、闯关挂机广告收益。每日预览读取各入口计数，不申请广告。
