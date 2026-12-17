# 03 · 自动挂机编排、多时钟唤醒与开关门控

本文档解析 `src/loop.mjs`、`src/loop-scheduler.mjs`、`src/factory-schedule.mjs`、`src/reward-schedule.mjs`、`src/automation-controls.mjs`、`src/automation-policy.mjs`、`src/activity-availability.mjs` 的协同设计，阐明自动挂机**按什么顺序执行、轮间如何被实时推送唤醒、以及三层开关如何生效**。

---

## 在线福利

`onlineWelfare` 在冲榜检查后和免费领奖阶段核对到期时间，轮间通过 `runDue` 复用账号队列。活动总开关及任务开关分别为 `activityAutomation.onlineWelfare` 和 `schedule.onlineWelfare`。登录成功记录 `readyAtMs`，计时统一按服务器校正的秒数。后续以领取时间 `gotTs` 为先，缺失时复用账本确认时间或首次观察时间。手动执行后清除旧期限并唤醒调度。换日触发复查，每一档仍要以实际已领状态为准。

## 货轮及硅矿保护

详细货轮、旧版世界宝藏和硅矿共用 `contest-safety.mjs`。旧版也由 `loop.mjs` 传入账号账本。出发前复查保护状态，保护时不追加新派遣，保留已有占用核对与独立的 `retreatOnly` 撤回。停派不改变已存设置。验证见 `tools/selftest-update.mjs`、`tools/selftest-silicon.mjs`。

## 1. 单轮挂机主循环执行管线（`runLoop`）

每一主轮运行在一个 `scheduler.run(...)`（即 `server.mjs` 的 `enqueue`）内，串行依次执行以下 12 个业务阶段。期间在多个安全检查点穿插 `checkFactoryDue({ checkpoint: true })`，让工厂及时收货补产。

家园在扩展任务检查后执行，每批最多 6 步。完成操作后可在轮间 5 秒接续，等待状态时每分钟重查，写入与其他同账号任务共用串行队列。工坊按订单最高需求等级升序规划制作和交付，同级以合成所需的一级棋子总数、到期时间和槽位打破平局。低等级订单当前无法推进时，再检查下一单。

宝箱领取使用 `collectRewards` 开关。每天按服务器北京时间核对工坊商店免费宝箱的价格、限购余量和已购次数。领取在发送前记账，通过同日同商品的次数增长确认。奖励区棋子需要另行取到棋盘，只需一个空位即可开箱，钱币和体力瓶沿配方合到最高级才使用。棋盘占满时，先合成非订单副产物和多余棋子腾位，再考虑暂存仓库。订单模式还可合并生产器或回收仓库中可配对的棋子。

装修、科技和购置家具读取背包 `AllItem` 中的家园币并执行保留量。开放楼层后按 `HomelandFloorCfg.taskIds` 完成基础装修，费用来自 `HomelandCleanTaskCfg`。只有服务器确认楼层全部任务完成，才纳入家具落点选择。`CounterInfo` 的 `HOMELAND_COIN` 为购置家具和科技的累计消费，达到 `HomelandLevelCfg.cost` 并满足角色条件后即可免费升级家园。各动作按游戏状态确认，只有实际支出计入当日家园币用量。

```mermaid
flowchart TD
  Start(["主轮开始\nrefreshConfig() 切换最新配置/地图快照\nbeginAdRound(client) 重置无权益广告单轮计数"]) --> P1

  P1["1. 基础任务与日常行动\n(CLI无isEnabled时跑 surveyTasks)\n日用行动 surveyDailies/runDailies: 免费/券招募·点金·竞技场·折扣店\n海盗日常扫荡 runPirateSweeps"] --> CP1["检查点: checkFactoryDue"]

  CP1 --> P2["2. 免费领奖与基础试炼\nclaimRewards: 主支线/每日/活跃箱/赠礼/邮件/满额挂机收益\n紧接 claimAfkAdNow (挂机广告仅开放60秒)\nclaimAdShop · sweepTrials(首轮免费) · claimGuildWelfare\nrunExtraTrialSweeps (试炼钻石/免广扫荡)"] --> CP2["检查点: checkFactoryDue"]

  CP2 --> P3["3. 扩展免费奖励与周期/限时活动\nworldOnlineRewards · VIP/职级/限购/升星/冲榜/战报/积分赛/Boss伤害/漫剧/擂台\n活动组: 军备·走江·法旨·赛季宝箱·罗盘·海商王(checkMerchant)·风采\n酆都签到/免费 · 免广告招募 · 英雄累计招募"] --> P4

  P4["4. 兼容领奖与不差钱商人\n旧版活动/周活动免费领奖(排除已走新账本的映射项)\nrunAutomaticWeekOrder (不差钱商人自动交单/钻石补料/领终奖)"] --> CP3["检查点: checkFactoryDue"]

  CP3 --> P5["5. 兼容旧规则服务 (若未被新模块接管)\nserviceGuildOrders / serviceGuildAid / serviceEquipmentCrafting\nserviceRadar / serviceTreasureLoot / serviceMuseum / servicePetBreeding / serviceHeroGrowth"] --> P6

  P6["6. 推关与试炼自动推进\nrunChallengeRound(mode='progression'): 主线与已选试炼各挑战一关\n(共用5s节拍 battle-pacing，跨重连保留连续失败计数)"] --> P7

  P7["7. 藏品招募 · 钓鱼 · 船只 · 周活动\nserviceAntiqueRecruit · upgradeFishingOnce / fishOnce\nfishBook / newbieLogin · 酆都驱邪/解符\nserviceBoats(潜水/拾荒及船坞强化) · claimWeekly(勇士战令等)"] --> CP4["检查点: checkFactoryDue"]

  CP4 --> P8["8. 海面基地经营 (核心)\nclaimAdSpeedUps(生产/建筑/博物馆广告加速)\nsurveyWorld + baseDemands -> planWorld -> runWorldRound\n(漂浮物/藏品箱 -> 收成品 -> 竣工 -> 交居民单/协商 -> 排产 -> 建造/升级)\n核对 OnWaterResponse 更新工厂完工时钟 · serviceCargo(贸易港)"] --> P9

  P9["9. 基地扩展设置 (hasBaseWork)\nsurveyBaseAutomation -> planBaseAutomation -> runBaseAutomation\n(新版博物馆探宝/升级 · 海兽培育/投喂/进阶/放生 · 随机事件 · 潜水钥匙开箱)"] --> P10

  P10["10. 英雄养成 · 锻造 · 藏品养成\nplanHeroes/runHeroPlan (需 loop.heroes && heroes.enabled)\ncheckForge (装备自动锻造) · checkAntique (藏品激活/升星/大师/套装)"] --> P11

  P11["11. 联盟扩展与超凡英雄 (checkExtended)\nrunAllianceAutomation(募兵/互助/福利/科技) · serviceGuildShips · serviceGuildForts\nrunHeroRaidAutomation(超凡英雄挑战/订单/转盘/领奖)"] --> P12

  P12["12. 舰队统一调度 (checkDispatch)\n服务端核销 → 战后满修 → 城战预留 → 按优先级安排任务\n非城战时段检查世界资源，再检查空闲舰队中心驻扎"] --> End(["主轮结束\nonRound(summary) -> 进入轮间多时钟睡眠"])
```

---

## 2. 轮间多时钟睡眠与实时推送唤醒机制

竞技场自动挑战在主轮入口和轮间共用一个时钟和账号串行队列。只开日常挑战时持续消耗现有券，独立于每日任务进度。只开结算冲榜时等到服务器北京时间 23:40 再用券。两项都开时，按恢复上限和下次发券时刻，在 23:40 前为会溢出的一张券腾位。发券时间已知时提前 2 分钟唤醒，满券无倒计时时按完整的 2 小时恢复周期判断。每场重读库存和对手，发送前复查开关与时段。晚间冲榜 23:55 后可以扫荡余券，23:58 截止发起。账本按当天挑战次数防重，重连继续核对未确认战果。白天场次独立于晚间的起始名次、耗券和战败计数。

跨服积分赛通过 `nextLeagueRankCheck` 接入主轮和轮间唤醒，轮询遇异常时按指数退避（常规 30s 起、服务端拒绝 60s 起，上限 5 分钟）并对同类报错做 10 分钟日志节流，恢复成功、配置变更或时钟更新时立即重置。常规自动冲榜默认开启，每天开放时段用现有券选择预判可胜场次，优先高位，已到第 1 名则等待。若单独设定周日目标，当天保留挑战券直到专门策略启动。它按服务器校正时钟执行，默认北京时间周日 22:00 启动，23:40 检查降段名次，23:59:30 后停止发战。降段撤将前持久保存原阵容，只选择当前可挑战的本组榜末。逐场核对榜末、战果和排名。结算核对与阵容恢复可在周日发战窗口结束后接续。

在相邻两轮之间（默认 `everySeconds = 60` 秒），`runLoop` **不是死睡 60 秒**，而是通过 `createLoopScheduler` 计算所有子时钟的最近到期时刻 `wakeAt`，同时监听服务器主动推送与配置修改事件，实现**事件驱动的即时串行唤醒**。

```mermaid
flowchart TD
  WaitLoop{"进入轮间等待\nDate.now() < nextRound ?"} -->|"是"| CalcWake["取所有子时钟最小值 wakeAt = min(...)"]
  WaitLoop -->|"否"| NextRound(["开启下一主轮"])

  subgraph Clocks["独立子时钟来源"]
    C1["主轮到期: nextRound"]
    C2["活动开放/结束边界: nextActivityBoundary"]
    C3["工厂最早完工 / 兜底时钟: factorySchedule.nextAt()"]
    C4["建筑升级 30s 周期: upgradeAt"]
    C5["海商王到港/刷新/行情时钟: merchantNext()"]
    C6["舰队调度含城战检查、战后 21:00 世界资源更新、中心驻扎及万吨整点唤醒"]
    C7["联盟与超凡英雄 60s 时钟: extendedNext()"]
    C8["锻造 / 藏品养成时钟: forgeAt / antiqueAt"]
    C9["挂机满额收益到期: afkAt"]
  end

  Clocks --> CalcWake
  CalcWake --> Sleep["scheduler.waitUntil(wakeAt)"]

  subgraph PushWakes["可提前打断睡眠的实时唤醒源 (仅唤醒, 不直接发协议)"]
    W1["建筑/工厂状态推送 -> factorySchedule 唤醒"]
    W2["海商王价格/到港/刷新推送 -> merchantMonitor 唤醒"]
    W3["货轮跟随目标出发或限定时段下收到刷新推送 -> 巨轮复查"]
    W4["舰队归队推送 -> watchFleetMaintenance 唤醒 (maintenanceAt=0)"]
    W5["硅矿/联盟商船/工事/超凡英雄推送 -> siliconAt=0 / extendedAt=0"]
    W6["SCAllActivity / SCServerTimeChanged -> activityVersion++ 唤醒"]
    W7["网页保存配置 -> automationSettingsChanged 立即唤醒"]
  end

  PushWakes -. "scheduler.wake()" .-> Sleep

  Sleep --> DispatchDue["醒来后通过 scheduler.runDue(...) 经账号队列串行执行到期项:\n1. 活动边界变化 -> 清理活动调度缓存并立刻跳入新主轮\n2. factorySchedule / checkUpgrade -> checkFactoryDue\n3. merchant -> checkMerchant\n4. extended -> checkExtended\n5. dispatch -> checkDispatch\n6. forge / antique / afk -> 各自独立检查"]
  DispatchDue --> WaitLoop
```

> **设计要点**：
> - 所有推送监听器（`wire()` 与 `runLoop()` 内）**绝不在回调里直接发协议**，只能置脏标记并 `scheduler.wake()`（或通过 `server.mjs` 的防抖 `scheduleSettlement` 投入 `enqueue`），确保绝对串行与防重入。
> - `reward-schedule.mjs` 维护每个任务键的下次预计到期时间（`due(key)` / `defer(key, ts)` / `clear(key)`），避免已达当日上限或冷却中的任务每轮无效轮询；角色升级推送（`SCPlayerExpUpdate`）会自动清空受等级解锁影响的任务缓存。
> - 开启万吨刷新时段后，详细和旧版挂机均按服务器校正时钟在北京时间 08:00、09:00、10:00 检查货轮。`treasure-refresh.mjs` 在同一游戏连接内用整点前后的完整列表确认新 UID 所属批次。选中部分批次时，规划和发送前复查均只放行能确认属于所选批次的万吨。

---

## 3. 三层开关门控、新旧接管与活动下线过滤

系统同时兼容早期平铺任务键（`automationTasks` / `schedule.*`）与新版结构化配置（`automation-settings.mjs`），任何自动化动作发送前必须依次通过多层门控检查：

```mermaid
flowchart LR
  G0["0. 活动下线与时间窗过滤\nactivity-availability.mjs\n(isActivityTaskAvailable)"] -->|"已下线且服务端未重开 -> 跳过"| Drop["拦截跳过 (保留历史设置值)"]
  G0 -->|"可用"| G1["1. 顶层总控制门控 (automation-controls.mjs)\n• loop.world (基地全部)\n• loop.dailies + dailies.enabled (日常行动/任务)\n• loop.tasks (主支线/成就)\n• loop.heroes && heroes.enabled (英雄养成)\n• resources.allowDiamonds (所有钻石消费)"]

  G1 -->|"总控关闭"| Drop
  G1 -->|"总控开启"| G2["2. 模块总开关\nbuilding / factory / farm / resident / gather / cargo\nmuseum.runEnabled / radar.runEnabled / forge / antique\ntreasure / cityWar / worldBoss / silicon / alliance / progression"]

  G2 -->|"模块暂停 (保留细项)"| Drop
  G2 -->|"模块开启"| G3["3. 新旧模块接管检查 (takeoverReason)\n避免同功能双跑"]

  G3 -->|"新版开启 -> 旧 schedule.* 让位"| NewPath["执行新版模块 + 详细策略/预算"]
  G3 -->|"新版关闭 -> 允许旧规则接续"| LegacyPath["执行兼容旧服务 (service*)"]

  NewPath --> G4["4. 细项开关 + rewardSchedule.due() + 消费护栏\n(详见 04-safety-guards-ledger-and-recovery.md)"]
  LegacyPath --> G4
```

### 关键接管对照表（`loop.mjs` 的 `takeoverReason` 与 `nativePreferenceEnabled`）

| 新版详细模块开关 | 开启后自动接管的旧 `schedule.*` 任务 | 关闭新版后行为 |
| --- | --- | --- |
| `radar.runEnabled !== false && radar.enabled` | `radarAuto`, `radarRepair` | 若旧开关开着，恢复旧规则 |
| `forge.enabled` | `equipmentCollect`, `equipmentCraft` | 恢复原装备厂简单收/续产 |
| `loop.world && museum.runEnabled !== false && museum.enabled` | `museumCollect`, `museumExplore`, `museumAchievements` | 恢复原博物馆简单规则 |
| `loop.world && pet.enabled` | `petCollect`, `petBreed` | 恢复原海兽简单规则 |
| `treasure.enabled` | `treasureLoot` | 恢复原巨轮简单派遣 |
| `loop.heroes && heroes.enabled` | `heroGrowth` | 恢复原英雄成长 |
| `alliance.enabled` | `guildOrders`, `guildAidHelp`, `guildWelfare`（开启 `alliance.mutual` 同时接管 `guildAidCollect`） | 恢复原独立联盟开关 |
| `progression.enabled` + `progression.mainline` | 原 `schedule.stageAuto` 已版本迁移至 `progression.mainline` | 统一由 `challenge-automation.mjs` 管理 |


## 盟主席位轮换

盟主管理独立于挂机总开关。每个连接使用一个 `guild-leader.mjs` 消费者，按账号、区服、角色及联盟持久化候补队列、指挥、截止时间与待回读写操作。实时联盟聊天只入队并唤醒。后台定时器进入账号的 `enqueue`，长挂机轮次在持有同一写队列的检查点也能回收过期席位。每次任免前重新读取成员分组、R2 分页与本人联盟身份，仅给由候补队列发起、且回读确认的晋升记录创建 60 秒期限，指挥免计时。旧版没有任命来源的期限在加载时清除。在位成员不会因为名单扫描而开始计时。手动批量降 R2 只在明确确认的命令内逐人执行，不保存可重放的批次。提交后用职级回读确认。断线不能写入，连接恢复后使用原截止时间优先处理逾期成员。


盟主页在连接断开时禁用任免并停止席位轮询。若页面错过断线通知，席位只读接口会返回当前不可用的原因，页面据此同步账号状态。联盟聊天按实际加载的协议包读取和发送频道字段，兼容数值枚举和带 type 的频道对象。

盟主申请使用相同的账号和联盟隔离。仅 `apply` 手动写入联盟聊天及 `PrivateChatSendRequest`，各一次。后台每 10 秒通过 `readJob` 查询一次 `GuildInfo`，在 120 秒窗口内最多 12 次。身份推送可提前确认成功。重连仅恢复剩余的只读检查，重复 HTTP 请求通过轮次 ID 去重。取得 R5、主动停止或超时后均不重发。

macOS 的控制台和命令行挂机使用 `platform/keep-awake.mjs`。第一个挂机启动时用 `caffeinate -i -s -w` 阻止自动休眠，允许显示器熄灭。最后一个挂机结束或主进程退出时释放。无法阻止合盖或显式睡眠。

世界 Boss 在北京时间首选时段内按专用阵容备战。错过后，在同一游戏日继续补打，19:00 后且已过时段、专用方案受阻才用勾选的合格舰队。城战独占时只核对和恢复。仅锁定本次换装、借将和出征涉及的舰队。有限轮数结束后继续核对已开始的操作。城战在线奖励在轮间和主轮检查点均可执行，职位变动使旧请求失效。

### 军备竞赛

`military.enabled` 接管原军备领奖任务，受日常总开关控制。主轮及轮间通过同一账号队列执行，一次只消费一个已复查的动作。确认后最快一秒继续，等待状态三十秒后复查，修改配置会唤醒调度。结算时间使用服务器校正时钟。跳过日保留计分资源。参与日先领可领取的积分档，追分后立即复查。仅领末档以实际第五档为准。运行日志记录当前主题、本人积分、首末档和已领取档数，预算不足或没有可执行队列时记录原因。居民订单达到每日末档后继续到个人上限，0 表示不限。仅当当期军备启用、居民单计分且目标未完成时接管额外订单。联盟募兵读取 1012 的当日目标，超出部分留给军备。读取失败、积分延迟、预算触底或换场时保留剩余资源。

## 每日任务模式

主轮先处理原持续玩法，末段由 daily-mode.mjs 读取每日进度并补差。daily-goals.mjs 统一判断归属。首选博物馆目标缺料后，收货和最早 15 分钟截止时间可提前结束轮间等待。恢复连接后按原截止时间复查。城战结束后十分钟内每分钟复查一次领地，城战时间、宣战和地块推送可提前唤醒。
