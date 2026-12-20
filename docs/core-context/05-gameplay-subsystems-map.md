# 05 · 全玩法子系统地图与二次开发模块索引

本文档将 `src/` 下 150+ 个模块按 **6 大业务域** 归类成速查矩阵，并提炼 4 个最复杂子系统的核心决策流程图与二次开发测试映射表，方便开发时 5 秒精准定位源码文件。

---

## 1. 六大业务域源码地图

### 域 A：基地生产、农田、港口、采集与联合排产

| 子系统 | 核心模块 (`src/*.mjs`) | 核心职责与关键约束 |
| --- | --- | --- |
| 海面总经营 | `world.mjs`, `factory-production.mjs`, `factory-schedule.mjs`, `order-reservations.mjs`, `gold-reservations.mjs` | 收成品、建筑竣工、空位首建、余料升级、居民订单（12级起实际缺料或禁耗时协商，本轮可收齐则先等收货）、工厂按空位批量串行下单（最多 6 格）、协作调整原生自动生产（≥60s 间隔）、完工时钟接续 |
| 需求联合排产 | `production-planning.mjs`, `production-optimizer.mjs`, `production-snapshot.mjs`, `production-timing.mjs`, `production-planning-ui.js` | **只读**分层排程优化器：汇总订单/建筑/联盟募兵/红船/博物馆/海兽需求，按「需求优先级」逐级最小化齐套时间，上游继承优先级，输出实测/估算工期上下界与最优性证明 |
| 农田与贸易港 | `farm-planting.mjs`, `cargo.mjs` | 农田自动选种与自定义作物互斥，播种先核对地块与完整库存。贸易港按日限制装货批次，收货不占额度。与居民订单共用 `reviewOrderRace` 确认金币计分和当前军备目标。仅放行已复核的请求，按船号拦截军备未决操作，回读状态 1 确认出发。回归见 `tools/selftest-military-race.mjs` |
| 采集、船只与钓鱼 | `boats.mjs`, `fishing.mjs`, `fishing-upgrade.mjs`, `collections.mjs`, `antique-floaters.mjs`, `resource-fields.mjs` | 统一挂于「采集」总开关；潜水/拾荒/钓鱼需对应玩法 ≥2 级；潜水钥匙每轮最多开 1 把；漂浮物/藏品箱打捞；钓具金币预留独立 |
| 接管状态同步 | `manual-production-sync.mjs`, `manual-forge-sync.mjs` | 暂停托管恢复或顶号重连时自动同步工厂/农田/装备厂/库存，归档旧锁但不清除未知消费预算 |

### 域 B：英雄、装备、藏品、海兽、博物馆养成

| 子系统 | 核心模块 (`src/*.mjs`) | 核心职责与关键约束 |
| --- | --- | --- |
| 英雄与阵容 | `heroes.mjs`, `appointments.mjs`, `hero-equipment.mjs`, `lineups.mjs`, `fleet-formation.mjs`, `progress-automation.mjs` | 按游戏红点条件升级/升星/升技能（可设经验保留与万能碎片）；自动职位任命；装备空槽补齐与强化；游戏攻略推荐阵容（仅点击应用，出征舰队不可换阵） |
| 装备制造与锻造 | `equipment-forge.mjs`, `equipment-crafting.mjs`, `equipment-automation.mjs` | 17 级装备厂；详细锻造按配方勾选顺序排产、达到下单上限不阻挡完工领取、游戏原生自动锻造开启时等待；分解仅处理闲置未养成对象（**无法读取客户端本地锁定**） |
| 藏品养成与招募 | `antique-upgrade.mjs`, `antique-recruit.mjs` | 自动激活（仅普通碎片）、升星（可用万能碎片）、大师等级与套装升级（受金币保留与日预算限制，不花钻石）；免费/广告招募与累计档位领奖 |
| 博物馆与海兽 | `base-automation.mjs`, `museum.mjs`, `museum-materials.mjs`, `pet-breeding.mjs` | 博物馆（28级）：1–3 倍时长派队、指南日限、到期先结算再领奖再派；海兽（23级）：按品种品质上限培育/投喂/进阶/放生（已升星红兽保留，**无法读取本地锁定**） |

### 域 C：世界地图作战、舰队与挑战推关

| 子系统 | 核心模块 (`src/*.mjs`) | 核心职责与关键约束 |
| --- | --- | --- |
| 远征 | `expedition.mjs`、`expedition-loadout.mjs` | 独立于世界远征舰队。读真实关卡、名单、血量与待选增益，预览本轮换装和阵容。执行一关后回读，确认胜利再选增益。进度类写操作用账号队列与持久记录防止未知结果重发。 |
| 推关与试炼 | `challenge-automation.mjs`, `stages.mjs`, `trials.mjs`, `trial-sweeps.mjs`, `battle-pacing.mjs` | 挂机主线/试炼共用配置与失败上限（跨重连保留）；手动挑战参数独立；主线与试炼在账号队列共用 5s 发送间隔，明确拒绝不计战败，未知战果不重发 |
| 竞技场 | `arena.mjs`, `arena-rush.mjs` | 只开日常挑战时有券就打。两项都开时白天攒券并在发券前腾位，只开冲榜时白天全程留券。23:40 起优先挑战战力上限内的最高名次，同一对手三次确认战败后换人。入口为「挑战 → 竞技场」。 |
| 跨服积分赛 | `league-state.mjs`, `league-operations.mjs`, `league-sunday.mjs` | 候选积分按 int64 转安全整数。临时调序记录原阵容和按位置重编号后的阵容摘要。战后仅对已核实的临时阵容执行逆向换位。周日升保降由段位和实时排名驱动，降段只允许对本组榜末主动掉分。 |
| 海盗讨伐与扫荡 | `pirates.mjs`, `pirate-advance.mjs`, `pirate-board.mjs`, `pirate-recovery.mjs`, `pirate-sweeps.mjs` | 首杀按本人首杀记录推进；日常扫荡用每日免费次数（无舰队、不耗汽油）；未知首杀等待个人战报证据或 15 分钟归队窗口 |
| 万吨巨轮 | `treasure-loot.mjs`, `treasure-follow.mjs`, `treasure-reward-filter.mjs`, `treasure-refresh.mjs` | 默认「只抢万吨货轮」。可按北京时间 08:00、09:00、10:00 的刷新批次筛选万吨，也可在 21:00 后用中小货轮兜底补足每日 3 次奖励。跟随名单用于同船首次出征，确认后按反复攻占设置接续。遵守避战、外盟以及奖励的精确与通配筛选 |
| 城战接续 | `city-war.mjs`, `city-war-targets.mjs`, `city-war-speed.mjs` | 逐队设置攻守、维修及行军加速档位。原生委任关闭或已达配置额度后接续，在职责允许的目标中按队列分流，同队列从实际返城点就近，拥挤不停派。派遣确认后，行军剩余时间高于目标时按钻石预算逐次加速。免费驻防保持 0 行军汽油 |
| 城战奖励加倍 | `world-online-double-rewards.mjs`, `world-online-rewards.mjs` | R5 到点普通领取，等待期间接任盟主也按 R5 处理。其余成员到点发暗号，至少两分钟后才重发。R4 领取并核对回执，通过暗号升任者领完自降 R3 或 R2。剩余时间不足后续档位总冷却加 90 秒时，R2/R3 复核后普通领。两种领取共用同一档位的防重记录 |
| 世界资源 | `world-fields.mjs`、`world.mjs` | 场景城市表 guildIndex 识别本部，地图资源格与实时归属、本人地块交叉核对。按玩家排序优先，再按同类等级降序。空位可补，失城地在非战时先换。有效地换优须在 21:00 和服务器城战结束之后。专项为 `tools/selftest-world-fields.mjs` |
| 中心驻扎 | `fleet-station.mjs` | 常规派遣和资源地之后，空闲舰队按山景城到所有安全己城的距离取最小值。已在等距驻点则不动。城战从实际己城驻点计算出发路程 |
| 世界 Boss 与战后维修 | `world-boss.mjs`, `fleet-maintenance.mjs`, `fleet-availability.mjs`, `fleet-settlement.mjs` | Boss 当天参与为 0 时派 1 支空闲舰队。专用阵容由 `world-boss-preset.mjs` 和 `world-boss-loadout.mjs` 管理，首选时段动态选船、定向撤回、换阵出征及战后还原。当天错过后补打，19:00 后仍受阻时只用勾选舰队兜底。战后维修复用启用城战/巨轮参数，空闲即普通补满耐久 |

### 域 D：联盟与硅矿自动化

| 子系统 | 核心模块 (`src/*.mjs`) | 核心职责与关键约束 |
| --- | --- | --- |
| 联盟募兵与互助 | `alliance-automation.mjs`, `guild.mjs`, `guild-orders.mjs`, `guild-aid.mjs`, `guild-mutual.mjs`, `guild-tech.mjs`, `guild-title-rewards.mjs` | 募兵独立备料开关；常驻互助（支持自定义/刷贡献、首条回赠确认、23:40 补齐）+ 独立单次互助任务；福利/职级礼包/科技升级 |
| 联盟商船、工事、情报 | `guild-ships.mjs`, `guild-forts.mjs`, `alliance-radar.mjs`, `radar.mjs` | 商船支持船员/船长、5 种选船策略、红船补料、末日兜底；工事仅捐已有选中材料；情报不开启原生月卡自动 |
| 硅矿自动化 | `silicon-mining.mjs` | 三舰队独立配置矿级、空位模式、战力排序、安全名单、追击与指定玩家追杀（支持采一次撤回/发现目标先撤再打）、占矿时段与日奖励上限 |

### 域 E：日常、周期/限时活动与广告奖励

| 子系统 | 核心模块 (`src/*.mjs`) | 核心职责与关键约束 |
| --- | --- | --- |
| 在线福利 | `online-welfare.mjs` | `AliPayOnlineRewardCfg` 与 `FreeRewardCfg` 唯一匹配七个「全渠道在线奖励」编号。按 `ChannelRewardInfoResponse.rewardInfo` 连续已领档位确定下一档。只发当前档 `GotChannelRewardRequest`，回读同档 `received` 才确认。回归见 `tools/selftest-online-welfare.mjs` 与 `tools/selftest-activity-actions.mjs`。 |
| 日常与基础领奖 | `dailies.mjs`, `daily-single.mjs`, `tasks.mjs`, `claim-rewards.mjs`, `mail.mjs`, `free-rewards.mjs`, `extra-free-rewards.mjs`, `extra-rewards.mjs`, `missing-rewards.mjs`, `side-rewards.mjs`, `world-online-rewards.mjs`, `hero-recruit-rewards.mjs`, `hero-show-rewards.mjs` | 邮件按服务端总数逐页读取，再以邮件 ID 回读确认。漫剧每日重看末集。擂台赛仅靠推送记录状态。赛季宝箱默认关（每箱 3 钥匙、每轮最多 5 箱） |
| 海商王全套 | `merchant-activity.mjs`, `merchant-planner.mjs`, `merchant-strategy.mjs`, `merchant-voyage.mjs`, `merchant-speed.mjs`, `merchant-upgrade.mjs`, `merchant-monitor.mjs`, `merchant-journal.mjs`, `merchant-report.mjs` | 批次成本核算、多商品采购、到港核价、紧缺情报自动共享、刷新等待、活动末期清仓窗口、指针加速与补购、商船解锁后独立记账升级、分期成交账本 |
| 超凡英雄 & 不差钱 & 周期活动 | `hero-raid-automation.mjs`, `activities.mjs`, `activity-actions.mjs`, `activity-automation.mjs`, `activity-availability.mjs`, `activity-catalog.mjs`, `seasonal-activities.mjs` | 超凡英雄（挑战/订单/转盘/领奖）；不差钱商人（统一调用 `runWeekOrder`，共用防重与预留）；军备/走江/酆都/罗盘/风采；按服务端下发时间自动启停并持久化目录 |
| 广告奖励 | `ad-rewards.mjs`、`ad-shop.mjs`、`extra-free-rewards.mjs`、`trial-sweeps.mjs` | 每日模式默认核对广告商店、英雄与藏品招募、试炼以及闯关收益。手机渠道读取登录客户端版本，核对免广告权益。原开关共用同一次执行和防重记录。专项为 `tools/selftest-daily-ads.mjs` |

### 域 F：只读总览、地图、礼包与平台基础设施

| 子系统 | 核心模块 (`src/*.mjs`) | 核心职责与关键约束 |
| --- | --- | --- |
| 总览、统计、排行、地图 | `world-overview.mjs`, `world-map-geometry.mjs`, `world-target.mjs`, `world-name.mjs`, `activity-statistics.mjs`, `activity-rankings.mjs`, `dispatch-preview.mjs`, `extended-preview.mjs`, `runtime-progress.mjs` | 全只读接口（经 `readJob`）；地图行军位置按起终点与时间推算，刷新间隔独立于挂机 |
| 礼包兑换 | `gift-codes.mjs`, `gift-code-catalog.mjs` | 多账号各自排队、发送跨账号严格串行；单账号失败只停该号，服务器限频停同批全部未发账号 |
| 账号、抓包、配置与日志 | `accounts.mjs`, `capture.mjs`, `capture-recovery.mjs`, `phone-login.mjs`, `config.mjs`, `config-contracts.mjs`, `resource-updater.mjs`, `resource-store.mjs`, `art.mjs`, `art-thumbs.mjs`, `fgui.mjs`, `console-log.mjs`, `console-output.mjs`, `trace-log.mjs`, `log-categories.mjs`, `src/platform/*` | 跨平台抽象层 `src/platform/` 封装 Windows 代理/证书/微信与抖音路径/终端滚动区 |

---

## 2. 四大核心复杂子系统决策流

### 2.1 工厂排产 & 联合排产优先级流

```mermaid
flowchart LR
  Sources["需求来源汇总\n1. 商人订单 (不差钱)\n2. 贸易港 (cargo)\n3. 居民订单 (剔除待协商单)\n4. 建筑首建/升级缺料\n5. 联盟募兵 / 商船空舱 / 互助 / 工事\n6. 博物馆 / 海兽消费备料\n7. 常规备货水位"] --> Inherit["原料配方展开\n中间材料与农田种子继承上游需求优先级\n扣除现有库存 + 在途队列 + 待收成品 + 独占预留"]
  Inherit --> Mode{"运行场景"}
  Mode -->|"只读联合排产\n(production-optimizer)"| Opt["按需求优先级分层最小化齐套时间\n共享设备排队 / 独立设备并行 / 等料插空\n输出分层上下界 + 投料序列 + 最优性证明"]
  Mode -->|"实际自动排产\n(world.mjs)"| Batch["同等优先级优先短耗时\n按工厂当前空余格数(最多6格)连续串行下单\n单次失败/拒绝/暂停立即中止后续并保留已发核对记录"]
```

### 2.2 海商王跨港走商决策流

```mermaid
flowchart TD
  Trigger["触发: 监控器到期 / 到港推送 / 价格刷新推送"] --> WinCheck{"处于游戏贸易窗口?\n(配置如 10:00-22:00)"}
  WinCheck -->|"否"| Skip["跳过并推迟到窗口开启"]
  WinCheck -->|"是"| Docked{"商船已停靠且非航行中?"}
  Docked -->|"航行中"| Speed{"开启指针加速且满足:\n库存、日限、保留量与成交时间允许?"}
  Speed -->|"是"| UsePtr["常规每程一根，最后交易日可按缺口追加"]
  Speed -->|"否"| WaitArrive["等待到港时间唤醒"]
  Docked -->|"已停靠"| Share["检查本港紧缺情报未共享 -> 自动共享并回读确认"]
  Share --> Reprice["重新核对本港实时报价与舱内批次成本"]
  Reprice --> Sell["盈利批次 (或末期清仓窗口内满足止损上限) -> 卖出"]
  Sell --> Upgrade{"空船已解锁且允许升级、满足钻石保留量和独立额度?"}
  Upgrade -->|"是"| DoUp["升级商船并核对回包+船级+完整钻石库存"]
  Upgrade -->|"否"| PlanBuy["特产送需求港，5级满舱有余钱再优化整船利润\n(无联盟共享时按基准价×折扣估算或选已知普通港)\n截止前清仓窗口停止买不完/卖不掉的货"]
  PlanBuy --> Sail["先买货 -> 发船前往目的港 -> 写入成交账本 merchant-journal"]
```

新配置目标 5,000 万。达标后仍走独立领奖流程。指针库存来自完整 AllItem，未知保持未知。`dailyPointerLimit` 默认 `200`（`0` 禁止使用，避免最后一天冲刺被历史 `28` 根日限过早截断）；加速与跳过日志同步输出今日指针用量/上限与背包库存，最后交易日库存为零或被日限截断时都会明确提示；空船且尚无本级历史成交时按乐观单趟上限推导所需航次下界，避免停港低估冲刺省时。升船费用仅用 `merchantUpgradeDiamonds`，保留全局允许消费和最低余额限制。出售利润加成采用精确整数向上取整（避免浮点多估 1 币），待确认售出按批次内容核对并兼容人工再采购后的持仓总值；加速瞬时到港兼容服务端归零的 `moveStartTime`；活动页与日志均展示当前累计利润与商会币。

### 2.3 城战攻守分工与原生委任接管流

```mermaid
flowchart TD
  Check["checkCityWar()"] --> InWar{"服务器处于城战时段?"}
  InWar -->|"否"| Release["释放城战时段预留"]
  InWar -->|"是"| Native{"检查 nativeCommissionLimit"}
  Native -->|"已关闭"| PickRole
  Native -->|"-1 (默认)"| WaitVip["等待服务器 VIP 原生委任额度用尽"]
  Native -->|"0 或已达 N 次"| CloseNative["发请求关闭所选舰队原生委任\n回读 MyFleetsResponse 确认关闭"]
  WaitVip -->|"用尽"| PickRole
  CloseNative -->|"已确认关闭"| PickRole["逐舰队按进攻、防守或双向职责列候选城"]
  PickRole --> Score["比较可达目标的本侧预计队列，同队列就近\n只有一个目标或全部拥挤也继续派遣"]
  Score --> Reverify["发送前复查宣战/归属/耐久/汽油(防守免油)/预算\n-> 写持久账本 -> 出征"]
```

### 2.4 广告奖励双路径决策流

```mermaid
flowchart LR
  Entry["广告任务触发\n(挂机收益/招募/试炼扫荡/广告商店/活动礼包/3类加速)"] --> Lv{"国内渠道 & 角色>=9级\n& 当日服务器有剩余次数?"}
  Lv -->|"否"| Skip["跳过/推迟"]
  Lv -->|"是"| Pass{"拥有免广告权益?\n(VIP特权或首充)"}
  Pass -->|"是"| Direct["直接发送领奖请求 -> 确认次数"]
  Pass -->|"否 (无权益)"| Limit{"挂机主轮且本轮已做过1次无权益等待?\n(挂机收益/手动入口除外)"}
  Limit -->|"是"| Defer["延后到下一轮 (防长时间阻塞账号队列)"]
  Limit -->|"否"| Wait["提交广告申请 -> 等待设定秒数(默认15s)\n等待期间暂停/断线则放弃不发\n超时返回“未完成”冷却5分钟; 结果未知留记录核对次数"]
  Wait --> Direct
```

---

## 3. 二次开发改动落点与回归测试速查表

| 改动类型 | 主要涉及文件 | 必跑命令 / 测试分组 |
| --- | --- | --- |
| 改 UI 布局、弹窗、主题色、组件 | `src/ui/*.tsx`, `src/ui/theme.css`, `src/page.mjs`, `src/*-ui.js` | `npm run build:ui` + `npm run test:offline` + 对应 `selftest-*-ui.mjs` |
| 改配置字段、迁移、开关门控 | `src/automation.mjs`, `src/automation-settings.mjs`, `src/automation-controls.mjs`, `src/automation-policy.mjs`, `src/settings-ui.js` | `npm run typecheck` + `node tools/selftest-settings*.mjs` + `node tools/selftest-switch-ownership.mjs` |
| 改消费护栏、账本、预留、核对 | `src/usage-ledger.mjs`, `src/automation-policy.mjs`, `src/spend-evidence.mjs`, `src/*-reservations.mjs`, `src/json-store.mjs` | `npm run typecheck` + `selftest-storage-transactions` + `selftest-guard-lifecycle` + `selftest-pending-operation` + `npm run test:progression` |
| 改协议连接、心跳、队列、重连 | `src/client.mjs`, `src/server.mjs`, `src/codec.mjs`, `src/manual-production-sync.mjs` | `selftest-client-heartbeat` + `selftest-connection-loss` + `selftest-login-recovery` + `selftest-console-recovery` + `selftest-console-background` |
| 改基地、工厂、农田、联合排产 | `src/world.mjs`, `src/factory-*.mjs`, `src/farm-planting.mjs`, `src/production-*.mjs` | `npm run test:production` + `selftest-factory-*` + `selftest-farm-planting` |
| 改舰队、城战、巨轮、海盗、硅矿 | `src/fleet-*.mjs`, `src/city-war.mjs`, `src/treasure-*.mjs`, `src/pirate*.mjs`, `src/silicon-mining.mjs`, `src/world-boss.mjs` | `npm run test:extra` 中对应 `selftest-{city-war*,treasure*,pirate*,silicon,fleet-*}` |
| 改海商王 / 超凡英雄 / 联盟 / 活动 | `src/merchant-*.mjs`, `src/hero-raid-automation.mjs`, `src/alliance-automation.mjs`, `src/guild-*.mjs`, `src/activities.mjs`, `src/activity-*.mjs` | `selftest-merchant-*` / `selftest-hero-raid-*` / `selftest-alliance-*` / `selftest-activity-*` |
| 改抓包、证书、APP 登录 | `src/capture*.mjs`, `src/phone-login*.mjs`, `src/platform/*` | `selftest-platform-recovery` + `selftest-capture-recovery-http` + `selftest-phone-login*` + `npm run test:capture` |
| 发版前完整验证 | 全部 | `npm test` + `git diff --check` |

### 军备估分和执行

`military-plan.mjs` 读取当期主题、分组和奖励，`military-actions.mjs` 把本主题的已支持动作转为收益、成本和先后条件，`military-estimate.mjs` 用可执行组合比较三个排名档。小组合枚举可负担的升级和队列用量，大组合比较不同选择顺序找到的方案。「仅领末档」目标为第五档。已授权长期预算时，当前批次不足以直接达到第五档可按下一档差额分批推进。确认积分或消费以后再重算，已达档未回读领奖时不追加。预估只涵盖当前可核实的资源和队列，城战胜负产生的功勋及尚未明确的贸易收入按实际到账计分。已到港货轮与可装货格按明确的金币奖励估算。`military-race.mjs` 负责实时预估、复查、执行和待确认消费核对。回归入口为 `node tools/selftest-military-race.mjs` 与 `node tools/selftest-military-http.mjs`。

## 庇护所与联盟互助

`homeland.mjs` 兼容家园与庇护所开放表。未决合成仅在两枚原件仍在原格、UID 与配方吻合时隔离原格及同类交单，保留未决票据；若两枚原件 UID 均已不在棋盘与仓库则自动解除工坊阻塞；其他不明确变化暂停工坊。`dual-combine.mjs` 在棋盘全满、仓库有空位且全盘非生产器棋子均落在订单链上时，可在能立刻开箱或推进首单生产的前提下暂存次要订单棋子腾位。`workshop-daily.mjs` 按唯一配置和当期目标识别工坊 20 点体力任务，日常只观察和回读领奖。贡献模式用本地 200 次上限同时约束赠送和备料。`guild-mutual.mjs` 的功勋明细缺失时记为未知。

## 每日任务模式

硅矿普通模式复用布尔字段 `emptyOnly`。true 只占空位，false 空位优先、同级矿区全部满位才筛选对手。安全名单、同盟、每舰和服务器共享次数（30 次/天）优先；支持 `reserveFights`（保留共享抢占次数）、`attackCooldownMinutes`（普通抢占冷却间隔）与 `vacantCollisionCooldownMinutes`（空位撞车返港未占位后的退避时间）。战力用整数交叉相乘并包含上限。行军和占位分开留证。货轮 `untilFull` 按不同目标数预留领奖名额，落账前复读服务器领奖计数，变化后重新规划。

tasks.mjs 按最近适用赛季和开服天数识别每日订单档位，逐档回读。ad-shop.mjs 对手机渠道单独核验版本及资格。museum-planner.mjs 分配整批任务，材料和英雄不能重复占用，补产、派遣、生产预览共用决策。职业、阵营、品质和星级仅影响推荐匹配，预读红色碎片地图的所有推荐名单，跨队匹配时每图最多两名推荐英雄，三人队发包前再核对一次。验证入口为 tools/selftest-daily-mode.mjs 和 tools/selftest-museum-materials.mjs。

实际生产与联合排产共用 automation-policy.mjs 的 productionPriority。来源排序控制顺序，已开启的任务自动补齐未列出的来源。原建筑、募兵、商船备料项改为提高优先级。
