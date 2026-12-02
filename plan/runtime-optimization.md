# 优化总路线：不改大数据结构的重构

Issue 是问题记录，不是实现真相；动手前仍以代码、host 行为和复现证据重新核对。每一项都拆成可以独立合入 `dev` 的小 PR，不要求一次完成整节。开始某一项时按本目录约定挪走或删除对应内容，不在这里维护百分比、状态或进度；已合入的部分直接从本文删掉。

## 三条总原则

### 1. 冻结大数据结构

允许重构代码、模块、提示词、默认值与界面，不改持久化的数据结构。冻结范围以存储域 v13 为准：

- `src/store.ts` 的 19 张表：`state`、`cards`、`past_segments`、`cognition`、`cognition_history`、`tasks`、`schedules`、`proposals`、`changes`、`inputs`、`runs`、`verifications`、`peers`、`inbox`、`recipes`、`links`、`recipe_proposals`、`github_poll`、`watchdog`。
- `src/storage.ts` 各表的 schema，以及 `src/contracts.ts` 里落盘的记录类型：`ChangeRecord` / `RunRecord` / 输入 / 验收记录、`RecipeBody` / `RecipeVersion`、`InboxRecord`、`TaskLink`、`Proposal`、`DotSettings`。

具体规则：

- 不加表、不删表、不改表名；不删字段、不改字段名、不改已有字段的语义；不升存储域版本。
- 要退役的字段或表**保留可读、停止使用**。例如 #107 去掉 LLM Judge 后，`watchdog` 表与 `watchdogMode` / `watchdogModel` 字段原样保留，只是不再写入、不再展示。
- 新能力优先做成**派生视图**（从现有表与 `artifacts/` 文件计算），不另立平行真相。
- 某一项确实绕不开结构变化时，停下来单独立项、由人决定，不在重构 PR 里顺手改。

### 2. 上游优先

每个 PR 的描述都要写一段「上游对照」：对应 dsh-superagent-prototype（`deepseek-ai/dsh-superagent-prototype@8c32a9d`，MIT）的哪篇文档或哪个模块，或 pstack（`cursor/plugins/pstack`，MIT）的哪个 skill / playbook。能引用设计就引用，偏离要写理由；上游没有对应物时写「无上游参照」。只搬设计和纪律，不再整模块搬代码：已移植的 `github-poll/*`、`background.ts`、`retry-health.ts` 正是 #104、#107、#111 的返工来源。

重构的做法沿用 pstack `poteto-mode/playbooks/refactoring.md`：

- 先用测试或快照锁定现有行为，再动结构。
- 先删后加：死代码、单调用者包装、多余校验先去掉。
- 调用方迁完就删旧 API，不留兼容双轨。
- 每一步都保持锁定的行为不变；减不了读者负担的改动就回退。

修 bug 沿用 `bug-fix.md`：先复现，失败的复现测试先于修复进入历史。

### 3. 管家授权

Dorothy 是有主见的管家，例行决定自己做，只在硬边界停。授权模型、放开清单与实现切片见 [butler-authority.md](butler-authority.md)。后面各轨道的工作不得重新引入「不确定就先问人」的门槛；新增的停工条件必须落在那份清单的硬边界里。

## 已核实的边界

- `zod` 已是正式依赖，并广泛用于 settings / storage / work / watchdog。忽略 #104 中「zod 违反仓库约定」的说法，不要仅为风格替换它。
- GitHub 外部内容永远是不可信数据。每条外部评论都先经过 Dorothy；转发时标明作者与原始 `author_association`。association 只是仓库关系，不是权限或授权。不允许外部内容直接 supplement 进可写任务会话。
- #108 的插件内 journal recovery 在 host import 模块之后运行；它不能修复「lib 损坏到无法 import」的情况，后者需要上游 host 的 pre-import recovery hook。
- 不做大爆炸式 `service.ts` 重写，不做常驻 LLM 监控，不实现 #68 的生产功能；#68 只做研究结论。
- `dot-worker` 撤掉，不再从宿主预设派生，由 Dorothy 在宿主所有可用预设里自选（#145 第 6 片）。`preset-visibility.ts` 的反射和 Safe Auto overlay 仍要等上游契约。

## 轨道 A：管家授权（先做）

#145。见 [butler-authority.md](butler-authority.md) 的实现切片 1–9。这一轨主要改提示词、`approval-risk.ts`、`self-settings.ts` 和工具面，不碰存储，所以排在最前。只读沙箱 shell 要等前置核实通过才动手。

## 轨道 B：执行正确性剩余

### #109 快照与 worktree

上游对照：superagent 用 `git worktree` 加 prepare 命令建任务目录，不做文件快照；这里的快照引擎是自研，原因是 dot 要给人看交付前后的 diff。

- Git 原生基线：在 Git 仓库里用 `git rev-parse HEAD` 加 `git status --porcelain=v1 -z` 记录基线，并接上流式 CAS（硬链接 / CoW），消除两次全量哈希。快照 manifest 只新增可选读取路径，旧 manifest 照常可读。
- Windows 8.3 短名与 junction 的规范化，先审计所有路径比较点再改（#136 评审结论）。
- 仓库内的合法软链与 gitlink。
- 验收通过时立即把交付冻结成隔离 commit，消除 closeout 后的漂移。
- 孤儿 worktree 的启动清理。
- 不要为了抄近路削弱 shell 写守卫。

### #104 GitHub 接入收敛

上游对照：superagent 的 `SourceKind` / `SourceRegistry` 和 `Engine.receive`（返回 `stored` / `duplicate` / `filtered`）。

- 把 webhook（`inbox-github.ts`）和轮询（`github-poll/*`）收敛到同一条归一化 → `InboxLedger` → `TaskLink` 管线，只换实现，`inbox` 和 `links` 两张表的结构不变。
- 保持 poll / webhook 交接与 #60 的语义。
- 分页「丢弃首页重拉」是有意保留的（#138 核实），不再改。

### #111 宿主解耦剩余

- `dot-worker` 的派生问题随 #145 撤掉该预设而消失，不再单独处理。
- 只有出现公开的上游替代时，才移除 Cordis `Symbol` / fiber 反射与 `session.append` 补丁；上游缺失就记录依赖，不加深反射。
- Arena 文档紧凑化可以做，前提是对外查询结果不变。

## 轨道 C：架构收敛

### #107 统一运行生命周期（最后一片）

上游对照：superagent `src/core/stage.ts` 用一张首条命中的阶段表推导 Ticket 状态；pstack principle「Model the Domain」。

- 删除 dot-watchdog LLM Judge 会话、`dot_watchdog` 工具、校准与诊断 UI。`watchdog` 表与相关设置字段按冻结规则保留不写。
- `untilQuiet` 的单次等待 jobs 订阅也并入 `RunLifecycleTracker`。
- 运行状态改成一张显式的阶段表，供看板与 attention 共用。

### #67 真实已读位置

上游对照：superagent `Engine.inputsRead` / `turnEnded`：

- 消息进入会话历史才算拿到；之后有 Report 或回合结束才算读过。
- 被取消或失败的那一步不算。
- 重启后照此恢复。

这些照搬到 Dorothy 的通知上。已读位置存进现有 `state` 行的已有结构；若必须新增字段，按冻结规则停下来单独决定。turn end 时再查一遍晚到的完成 / 报错 / 审批 / peer 事件；摘要永远不等于完整报告已读。不发明宿主 Stop Hook。

### #108 增量模块化

上游对照：superagent `docs/007-architecture.md`。

- 每种状态只有一个写入者。
- 调用方只拿到自己角色那部分接口（`EngineForSources`、`EngineForExecutor` 等 `Pick` 类型）。
- 副作用走持久队列（`Effects`），并在提交后才执行。
- 组合根（`Runtime`）不含领域规则。

拆分顺序：

- 按 `service.ts` 现有的分节（任务与工单、配方与提议、历史、知识与反思、宿主事件、收件箱与 GitHub、自升级、上下文与段落）逐个抽成模块，每个模块只拿它用到的窄接口。只在轨道 A、B 已经改到的区域动手。
- `index.ts` 的 54 个 `case` 改成路由表。
- `rollover` 的摘要移出 serial 锁，在最后的短提交前校验 seq。
- 用显式的不可变 turn origin 替代共享的 `activeTurnOrigin`。
- 这些都是代码搬家，`DotStore` 的公开读写面不变。

### #112 UI 与 attention

上游对照：superagent `000-philosophy`：

- 设置少：一个默认值适合几乎所有人时，就用默认值代替设置。
- 面板只显示需要人处理的东西，健康状态不占空间。

具体做法：

- attention 汇总不再完整物化 Board。
- 用 `wait` 版本号驱动按需刷新，替代剩下的 5 秒轮询（`settings-panel.tsx` 两处、`chat-panel.tsx`、`capabilities-mcp-panel.tsx` 两处）和重复的 `work.list`。
- 设置页按 tab 拆分并懒加载；能自适应的内部旋钮从界面上撤下，字段按冻结规则留在 schema 里。
- 删掉 #112 原文的「默认禁止 AI 提案篡改安全/模型设置」：设置的授权由轨道 A 决定。
- 合并 `work-board.tsx` 和 `board.tsx`。
- 用结构化的通知元数据替代 `chat-format.ts` 的反向正则。元数据写进已有记录的已有字段；写不下就先保留正则，不改结构。
- 词条只保留一个源，按当前语言加载。
- 独立的博客 JSON / catalog 设计保留，不回退。

## 轨道 D：新能力

- **#66 证据账本**：做成派生视图，不新建表。从 `runs`、`verifications`、`inputs` 和 `artifacts/evidence` 报告里，按稳定指针（`run:<id>#<scenario>`、`run:<id>`、`file:<path>`）把「谁发现、谁修、谁验」串起来。上游对照：pstack `show-me-your-work`（只追加，证据写指针不写正文），只吸收纪律、不引入 TSV。构建在 #67 的 seq 之上。
- **#144 官方起始配方**：四条配方（调查、修 bug、功能、独立审查）的 scenarios 与 notes 直接对应 pstack 的 `investigation` / `bug-fix` / `feature` playbook 和 `interrogate`（发现必须由一次运行证明，附命令与输出）。前置核实：宿主预设的 `skill-filesystem` 会从哪些目录加载 skill（工作区 `.agents/skills`、用户目录等）。能加载的话，配方 notes 只写 skill 名，由 Dorothy 提议安装 pstack skill（MIT）；不能的话，或核实之前，就把这些纪律直接写进配方 notes。

## 轨道 E：发布收尾

- #97：稳定发布之后，再把 ds-dot 提交到 awesome-dsh-plugin / DSH Market，并回应、关闭咨询。

建议顺序：A → B（#109 → #104 → #111）→ C（#107 → #67 → #108 → #112）→ D（#66 → #144）→ E。彼此不共享文件的项可以并行，不要求严格串行。版本只是规划意图，不是发布承诺：A 与 B 合起来是 `v0.6.0` 的候选，C 是 `v0.7.0` 的候选。

## 每个 PR 的门槛

- 从最新 `dev` 分支切出，使用 conventional title，以 merge commit 合入。
- 描述里写「上游对照」和「数据结构：无变化」；有变化就不该进这个 PR。
- CI 与 review threads 都必须完成。
- 可见前端改动要有真实 dsh web GIF；否则写 `No frontend changes`。
- 用户可见改动要更新 reference 与独立 blog JSON。
- 可行时先写回归测试；重构先锁行为再动结构。
- 如果服务跳过 Devin Review，不要声称它已经运行。
- 只完成部分范围的 issue 保持打开，直到剩余范围完成。
