# 04 · 消费安全护栏、预留账本、舰队优先级与断线恢复

本仓库最核心的工程复杂度在于 **“绝不在网络超时、丢包、重连、跨日或并发手动操作时重复花钱/重发派遣/打乱舰队”**。本文档梳理这三大安全子系统的精确机制。

---

## 1. 两层消费护栏与账本结算生命周期

涉及文件：
- 策略与护栏：`src/automation-policy.mjs`（`createActionGuard`、`usageLimits`、`resourceReserve`）
- 持久账本：`src/usage-ledger.mjs`（`createUsageLedger` → `data/automation-usage.json`）
- 业务核对证据：`src/spend-evidence.mjs`、`src/pending-operation.mjs`、`src/operation-log.mjs`
- 进程内内存预留：`src/order-reservations.mjs`、`src/gold-reservations.mjs`、`src/fleet-reservations.mjs`

**核心原则**：
1. 每次写操作获得**唯一票据（ticket）**，不能用相同请求体代替票据。
2. 写入前占用持久预算 + 内存预留（扣减材料/金币可用余额），防止同步延迟导致连续下单超额。
3. **禁止仅凭余额净降判断成功**（因为同时可能有收入/补产），也禁止将旧队列自然成熟误认为未知新请求成功；必须先查业务证据，再读完整库存结算。
4. `notSent` 仅归属于原写请求未发出；请求已发出后的回读或回调异常，**绝不能取消消费记录**。

```mermaid
sequenceDiagram
  autonumber
  participant Mod as 玩法模块 (world / forge / hero / dailies / ...)
  participant Guard as createActionGuard (automation-policy.mjs)
  participant Mem as 内存预留 (order/gold reservations)
  participant Ledger as createUsageLedger (automation-usage.json)
  participant Client as GameClient -> 游戏网关

  Mod->>Guard: before(step)
  Guard->>Guard: 1. 校验开关/连接/资源保留阈值 (钻石/蓝图/加速器/经验/金币)
  Guard->>Ledger: 2. withFileLock -> reserve(counters, limits, uniqueKey)
  Note over Ledger: 校验日上限(总预算 & 模块预算)与 uniqueKey 防重\n原子写入 pending[ticketId] + keys[uniqueKey](confirmed:false)
  Guard->>Mem: 3. 锁定本操作涉及的材料范围 / 金币占用\n保存发送前业务基线 (baseline)
  Guard-->>Mod: 返回独立 ticket

  Mod->>Mod: 发送前再次复查 enabled()（防等待期间被暂停/关开关）
  alt 发送前已关闭 / 未真正发出 (notSent)
    Mod->>Guard: cancel(ticket)
    Guard->>Mem: 释放材料/金币内存占用
    Guard->>Ledger: 删除 pending 与 uniqueKey，退回日计数
  else 发送协议请求
    Mod->>Client: request(...) 或 sendWatch(...)
    alt 服务端明确业务拒绝 (PromptResponse)
      Client-->>Mod: reject(prompt)
      Mod->>Guard: cancel(ticket)
      Note over Guard,Ledger: 释放内存预留 & 取消账本 pending
    else 收到明确成功回包 (含业务证据)
      Client-->>Mod: resolve(response)
      Mod->>Guard: after(ticket, outcome)
      Guard->>Client: (必要时) 读取完整业务状态 + 完整库存结算
      Guard->>Mem: 确认并核销内存占用
      Guard->>Ledger: confirm(ticket) -> 移入 confirmed, keys[uniqueKey].confirmed=true
    else 超时 / 断线 / sendWatch 无明确业务回执 (结果未知)
      Client-->>Mod: timeout / network error / sent-only
      Mod->>Guard: after(ticket, { status: 'unknown' })
      Note over Mem,Ledger: 保持 pending 与 uniqueKey（带 uniqueKey 跨日/跨重启不清空！）\n仅锁定本操作涉及的材料范围，不阻塞无关材料\n后续同进程重连或下轮继续按同一发送前基线核对业务证据
    end
  end
```

---

### 抢占限制与跨日保护

`CW_PAUSE_CONTEST_DISPATCH=1` 是进程范围的主动停派，不写账号处罚记录。只有与原派遣匹配的明确限制提示才写入账号账本 `safety:contest`。该键不消耗资源，保留到人工核查，无自动到期。限制提示导致的明确拒绝只退原派遣票据。未知结果保留原有防重与预算。两项新派遣的拦截是本地决策，不能推断服务器判罚范围。参见[适配说明](../update-2026-12-17.md)。

## 2. 舰队统一调度优先级与两代占用桥接

涉及文件：`src/fleet-availability.mjs`、`src/fleet-settlement.mjs`、`src/fleet-maintenance.mjs`、`src/fleet-reservations.mjs`。

多个玩法共享相同的远征舰队与汽油池，系统通过 **优先级列表 + 意向预留 + 持久在途记录 + 两代桥接** 解决冲突：

```mermaid
flowchart TD
  Start["checkDispatch() 开始 (每轮末尾或推送唤醒)"] --> Settle["1. 服务端实态核销\ncheckFleetSettlement()\n比对 MyFleetsResponse 与账本 keys\n注意: 舰队空闲 != 未知任务成功，解除占用时保留防重键与已确认费用"]
  Settle --> Maint["2. 战后自动维修 (最高优先)\ncheckMaintenance()\n复用已启用城战/巨轮的 autoRepair 配置\n空闲舰队普通补满耐久，维修中通过 hold() 锁定舰队"]
  Maint --> WarWin{"城战时段预留开启?\n(cityWar.reserveDuringWar)"}
  WarWin -->|"是"| ReserveWar["先刷新 checkCityWar()\n将有宣战目标的攻守舰队写入 dispatchStates('cityWar')\n目标数/在途未知时保守预留，不借给低优先级任务"]
  WarWin -->|"否"| OrderLoop
  ReserveWar --> OrderLoop

  OrderLoop["3. 按 dispatchOrder(settings) 依次调度\n默认顺序: 城战 -> 海盗首杀 -> 世界Boss -> 巨轮跟随 -> 普通巨轮 -> 联盟情报 -> 硅矿"]

  OrderLoop --> Gate{"目标舰队可用性四重检查\n(bridgeFleetReservations 桥接新旧两代)"}
  Gate --> C1["检查1: 服务端状态 state===1 且无 curGridIdx / treasureLootUid / chipWar\n城内空闲时 cityId 标识驻点"]
  Gate --> C2["检查2: 持久账本 fleetRecordReason()\n无未确认或未结束的舰队任务"]
  Gate --> C3["检查3: 高优先级意向预留 dispatchReservationReason()\n未被维修·城战时段或更高序位任务预留"]
  Gate --> C4["检查4: 旧版内存占用 legacyFleetReservationReason()\n无未确认结束的旧自动任务"]

  C1 & C2 & C3 & C4 -->|"全部通过"| Send["检查耐久/汽油保留/日预算 -> 占账本 -> 出征"]
  C1 & C2 & C3 & C4 -->|"任一不通过"| Skip["跳过该舰队，保留原因供总览/日志展示"]
```

非城战时段，常规调度后依次核对世界资源与中心驻扎。世界资源使用 worldField 区服和角色键串行处理，失城必须有明确的非本盟归属，复查时已收复则取消失城换地。弃地后须由本人田单确认空位，再重新读取最新归属、目标、舰队与汽油。占地未确认时占用派遣舰队和 worldFieldPetrol。pendingPetrol 将各玩法在途汽油合并扣除。关开关后只核对在途请求。中心驻扎按山景城距离选本盟最近驻点，用目的地及城内状态核对行军和到站。

每日模式的手机广告入口只在渠道、版本、等级和免广告权益确认后执行。招募核对业务次数及广告次数，试炼逐副本核对，挂机收益满额跨日时每日只允许一次提前普通领取，核对开始时间后才在 60 秒窗口内加领。

若开启 `cityWar.exclusiveDuringWar`（盟战期间独占调度，默认关闭），在服务器城战时段暂停海盗、世界 Boss、巨轮、联盟情报和硅矿的新派遣，继续城战接续与战后维修。采矿舰队达到首次采集条件后尝试撤回。城战时段内暂停中心驻扎，下一次出征从系统实际返回的己城选目标。

启用城战时段预留时，主轮在旧联盟情报派遣和维修之前先核对城战，确保首轮也能按预留使用舰队。

Boss 专用阵容按区服持久化受影响舰队、原始配置及逐步读回状态。未确认的换阵不重发。首选时段截止时先还原尚未出征的临时变更，再按每日计数补打。已发送或结果未知时只核对后还原。按时、补打、兜底共用同一天同一区服的一张首战票据。仅当原核芯数量不足，才以同系列更高等级、本英雄已佩戴或唯一空闲候选更新，保存时校验账号、版本与原方案，随后重读再换装。装备清理排除本轮换装涉及的装备 UID，避免临时卸下的装备进入自动分解。

> **海盗首杀特殊恢复规则**（`pirate-recovery.mjs` & `fleet-settlement.mjs`）：
> - 个人首杀战果未明但舰队已由服务端确认归队时，舰队可释放给其他任务，原防重键与汽油账目继续保留；
> - 若连“是否成功出征”都未确认，需等待 **15 分钟窗口** 且确认归队后才释放舰队；
> - 迟到的个人首杀成功记录或有完整参战证据的唯一匹配战败记录，可正式核销未知状态。

---

## 3. 网络中断与会话失效的恢复状态机

涉及文件：`src/client.mjs`（`closeReason`、`fatalReason`）、`src/server.mjs`（`connectionLost`、`startLoginRecovery`、`requireProductionSync`、`reconnectDelayMs`）。

普通网络异常和服务器发出的会话失效消息（`SCChannelExpired`）各有恢复流程。收到会话失效消息时，运行日志按服务端原因码显示同账号连接替换、服务器关闭、数据回滚、管理员结束会话或连接注册过期。协议日志通过业务记录的 `extra.channelExpiredReasonCode` 保存原因码，缺少时记为 `null`。所有原因码都进入下图的会话失效恢复流程。

```mermaid
stateDiagram-v2
  [*] --> Connected: LoginResponse(result=0)

  Connected --> NormalLost: 网络断开 / 心跳3次超时(heartbeat-timeout) / 序号断层(sequence-gap)
  Connected --> Kicked: 收到 SCChannelExpired (服务器结束当前会话)
  Connected --> FatalStop: 协议解码失败(protocol) / 登录被拒(login-rejected)
  Connected --> ManualPaused: 用户点击「暂停托管」/「断开」

  state NormalLost {
    [*] --> AbortAttempt: 中断当前 attemptController\n保留外层 loop.job、账本、预算、挑战计数
    AbortAttempt --> BackoffWait: 退避等待 3s -> 6s -> 12s -> 24s -> 48s -> 60s(封顶)
    BackoffWait --> Reconnecting: 尝试重连 (不触发生产强制同步, 继续核对原待决请求)
  }

  NormalLost --> Connected: 重连成功 -> 原进度无缝续跑
  NormalLost --> FatalStop: 重连遇登录拒绝或协议错误

  state Kicked {
    [*] --> MarkSync: 持久化 loginBlocked=true & productionSyncRequired=true\ngeneration++ · 停止手动推关/互助
    MarkSync --> CheckPolicy: 检查账号 login.autoReconnect 配置
    CheckPolicy --> WaitManual: 关闭 -> 停止自动登录，等待人工点击恢复/连接
    CheckPolicy --> PersistWait: 开启 -> 持久化等待状态到账号配置\n(常规间隔 或 深夜空窗期短间隔 ± 随机抖动)\n重启控制台后接续等待；改设置立即重算
    PersistWait --> TryReconnect: 等待到期 && attempts < maxRetries
    TryReconnect --> Exhausted: 达到最大重试次数 -> 终止
    TryReconnect --> SyncAfterLogin: 重连登录成功 -> 强制同步工厂/农田/锻造/库存
  }

  Kicked --> Connected: 同步成功 (挂机完整跑完1轮后清零 attempts)\n原运行中的挂机继续，未运行挂机的保持停止状态
  Kicked --> ManualPaused: 等待中被用户手动暂停/停止/关闭自动重连 -> 取消重试

  ManualPaused --> SyncOnResume: 用户「恢复托管」后再次连接/开挂机\n触发 productionSyncRequired 自动同步
  SyncOnResume --> Connected: 同步完成，按新状态重新规划
  FatalStop --> [*]: 停止挂机并报错，需人工排查
```

### 关键恢复边界一览

| 断线场景 | 是否自动重连 | 重连节奏 | 重连后是否强制同步生产 | 对挂机状态的影响 |
| --- | --- | --- | --- | --- |
| 普通断网 / 心跳超时 / 重传失败 | 挂机运行中自动 | 3s 指数退避至 60s | 否（继续按原基线核对未知操作） | 保留轮次、挑战失败计数、账本与预留，无缝续跑 |
| 会话失效 (`SCChannelExpired`) | 取决于 `login.autoReconnect`（默认关） | 常规间隔 / 深夜空窗期 + 随机抖动，有最大次数上限，**持久保存跨重启** | **是**（先同步工厂/农田/锻造/库存，归档无法核对的旧锁，保留未知消费与预算） | 原挂机恢复续跑；原未挂机账号恢复连接后保持挂机停止 |
| 协议错误 / 登录被拒 | 否 | — | — | 立即终止重试与挂机 |
| 用户点击「暂停托管」 | 否 | 取消一切自动重试 | 下次恢复连接时**强制同步** | 需人工点击「恢复托管」并重新连接/开启挂机 |

## 跨服积分赛扣券、购券与临时阵容

手动跨队移入海兽时，目标队保存请求携带来源队号 `releasePetFrom`。后端核对版本和精确海兽 UID，确认卸下来源队海兽，并回读验证其余阵容一致，再保存目标队。若第二步未确认，界面提示已卸下并刷新真实状态。

积分赛的一次挑战、临时调序和恢复都走同账号队列。`leagueFight:*` 在调序前记录阵容和原顺序，在发送前登记待核对战果。收到确切战果或匹配新进攻战报才核对该场。恢复时要求结算期和阵容一致，并且当前仍为本次临时顺序。`leagueTicket:*` 记录手动单张钻石购买，结合购券次数与两种余额核对。结果不明时保留记录，阻止重复发送。`leagueSunday:formation` 持久保存降段前阵容，恢复时校验队数与本次撤将结果，保留人工修改。

### 军备每日与当期预算

军备在共享消费护栏内同时占用当期各材料额度、钻石全局日限及适用的玩法额度。长期预算 `military.dailyAcceleratorLimit`、`military.dailyDiamondLimit` 默认均为 0，按账号每日重置用量。仅同日、同主题、同结算时间的单期额度可以生效。长期与当期同时授权时取较小值。启用 `farmAccelerators=reward` 后，种田日独立授权最多 4800 个加速器，若另有更低额度则遵循更低额度，钻石为 0。军备单独登记 `militaryAccelerators` 与 `militaryDiamonds`，同笔钻石也计入全局 `diamonds`。账号与角色的待确认动作持久保存在同一笔账中，核对具体养成对象、队列或次数变化，并读取完整库存。积分尚未同步时暂停追加支出。角色切换、预算缩小或榜单变化会在发送前取消旧方案。活动内换养成对象和降档均共用同一预算。

`military-reservations.mjs` 将自动执行范围绑定到当前异步任务和账号连接。已开启军备的普通自动任务在占预算前让出计分动作，排队期间变更则在实际发送前复查。军备仅放行本次核对的动作与参数。每日居民交单和联盟募兵以相同的 withReviewedMilitaryStep 作用域分别复核并放行单次请求，缺少当天进度、跨日或有未确认的同类军备消费时不放行。日常用券单抽与免费、广告招募分别处理，丢失扣券回执时需要招募进度及对应扣券证据。

## 每日任务模式

discount-daily.mjs 只为授权的当日折扣购买建立独立的权限视图，不修改持久化总开关。预留仍使用实际日预算和余额保留量。按区服、角色、游戏日和任务 1007 防重，商品编号仅作证据。每日只用明确定价为免费的刷新。

购买后货位可能立即补货，`DiscountShopBuyResponse.shopItem` 可能已经是下一件。用同一货位回执的顶层 `reward.asset` 与购买前的物品、类型和数量核对，兼容原商品已购标记，再核对同周期任务 1007。当天未决不补发。历史未决保留原键和预留，只有服务端下次重置时间为次日北京时间零点且任务为 0/1 时才允许新一天购买。回归见 `tools/selftest-daily-mode.mjs`。
