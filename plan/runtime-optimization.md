# 运行时优化：Phase 1–3 后续路线

Issue 是问题记录，不是实现真相；动手前仍以代码、host 行为和复现证据重新核对。每个 Phase 都拆成可以独立合入 `dev` 的小 PR，不要求一次完成整节。开始某一项时按本目录约定挪走或删除对应内容，不在这里维护百分比、状态或进度。Phase 0 的 stopgap 是这些工作的前置条件，刻意不在本文跟踪。

## 已核实的边界

- `zod` 已是正式依赖，并广泛用于 settings / storage / work / watchdog。忽略 #104 中「zod 违反仓库约定」的说法，不要仅为风格替换它。
- GitHub 外部内容永远是不可信数据。每条外部评论都先经过 Dorothy；转发时标明作者与原始 `author_association`。association 只是仓库关系，不是权限或授权。不允许外部内容直接 supplement 进可写任务会话。
- #108 的插件内 journal recovery 在 host import 模块之后运行；它不能修复「lib 损坏到无法 import」的情况，后者需要上游 host 的 pre-import recovery hook。
- 不做大爆炸式 `service.ts` 重写，不做 permanent LLM monitor，不实现 #68 的生产功能；#68 只做研究结论。

## Phase 1：存储与执行正确性

目标候选 `v0.6.0`；版本只是规划意图，不是发布承诺。

### 1. #110 剩余存储 / 记忆正确性

- crash-safe prune ordering / tombstones：保证 WorkBook restore 永远不会因为半写入顺序而锁死。
- 把 cards、pastSegments、cognition history 等大部头从 `state/current` 拆出。
- 单一 domain-wide serialized persistence queue，加幂等跨表 replay；不能假装共享队列本身就是跨表事务。
- dormant entries 的总 prompt/token budget 与检索策略。
- 移除 `n=3` 自动 recipe regression proposer 和 manual-cancel-as-quality-failure，同时保留客观统计。
- 验收：对每个写入步骤做 crash injection；普通对话不能触发巨型 `state` rewrite。

### 2. #109 Git 状态、快照与 worktree 正确性

- Git-native status baseline 尊重 `.gitignore` / submodules。
- streaming CAS / hardlink 或 CoW，消除双重 full hashing 与 O(N²) 行为。
- canonical real/on-disk paths，覆盖 Windows 8.3 短名与 junction。
- 合法 in-repo symlinks 与 gitlinks。
- accepted delivery 立即冻结为 isolated commit，消除 closeout 后漂移。
- `failedRounds` 按 round 记录，不 double-count。
- settling timeout / retry release。
- 不要为了抄近路削弱 shell write guards；write-scope UX 必须保持真实 confinement。
- 验收：>64MiB ignored artifact、并发 worktree 测试。

### 3. #111 runtime decoupling

- 将 compact Arena map 构建进 `lib`；先审计其他 runtime `src` imports，并证明 package 在无 `src` 时可用，再把 `src` 移出 package files。
- 用真实 model examples 归一化 gateway / routing prefixes / suffixes。
- `dot-worker` 从 host standard preset 派生并只做窄 overrides，不再静态复制 plugin roster。
- foreground threshold 调整为基于实际行为测试的 15–20s。
- 优先使用 public host APIs。

### 4. #104 剩余 GitHub 接入正确性

- cache `gh version` / `gh auth`，并在 auth failure 或长 TTL 后重查。
- 修复 first-page pagination duplication/drop 与真实 request budget accounting。
- 移除 `r.jina.ai` API fallback。
- 逐步把 webhook / poll normalization 收敛到 shared schemas / ledger / task-link pipeline。
- 在合适处继续使用现有 `zod`。
- 保持 poll/webhook handoff 与 #60 语义不变。

建议的独立 PR 顺序：storage crash safety → snapshot/worktree → gh subprocess/pagination → Arena/preset。若彼此无共享文件，独立 lane 可以重排，不需要严格串行。

## Phase 2：架构收敛

目标候选 `v0.7.0`；版本同样只是规划意图。

### 1. #107 + #65：统一运行生命周期

- 单一 deterministic `RunLifecycleTracker`，只订阅一次 session events / jobs。
- 统一 IdleChecker、RetryHealth、BackgroundQuietWait、watchdog signals。
- fake-running 要由实际 events / tool / delivery progress 判定，不能只看 silence。
- 按用户决定，在收敛中移除 dot-watchdog LLM judge session、`dot_watchdog` tool、watchdog model calibration/config；不以 permanent LLM monitor 替代。
- 保留 Phase 0 的 seq/idempotency 语义。

### 2. #67：真实读取游标

- 基于统一 seq 的 durable read cursor。
- turn end 时重查晚到的 completion / error / approval / peer events。
- summary 永远不等于完整 report 已读。
- 明确定义 restart/idempotency 语义。
- 不发明 host Stop Hook。

### 3. #108：增量模块化，而非重写

- 只在 Phase 1 PR 已触碰的区域增量抽取 DotModule。
- 之后用 route table 替换 switch。
- rollover summarize 移出 serial lock，但在 short commit 前做 seq validation。
- 用 explicit immutable turn origin 替代共享 `activeTurnOrigin`。
- host pre-import recovery 仍是上游依赖。

### 4. #112 剩余 UI / attention 收敛

- attention summary 不再 full Board materialization。
- 用 wait version 驱动按需刷新，替代 polling storm 与重复 `work.list`。
- 拆分 / lazy-load settings tabs。
- 合并 work-board / board。
- persist structured notice metadata，不再靠 reverse regex 还原。
- 单一 locale source，并按 active locale 加载。
- 保留独立 blog JSON/catalog 设计，不回退它。

### 5. #111 剩余 host 解耦

- 只有存在 public/upstream replacement 时，才移除 Cordis `Symbol` / fiber reflection 与 `session.append` monkey patch。
- 如果上游能力缺失，记录 upstream dependency；不要加深 reflection。

## Phase 3：新能力与发布收尾

- #66：append-only per-change evidence ledger，使用稳定指针，构建在 Phase 2 的 seq/cursor 上；不要创建与 WorkBook 竞争的平行真相。
- #68：只做「任务等待期间切换模型」的可行性研究与结论文档；该项不落地生产实现。
- #97：稳定发布之后，再把 ds-dot 提交到 awesome-dsh-plugin / DSH Market，并回应、关闭咨询；不要在稳定性完成前进行。

## 每个 PR 的门槛

- 从最新 `dev` 分支切出，使用 conventional title，以 merge commit 合入。
- CI 与 review threads 都必须完成。
- 可见前端改动要有真实 dsh web GIF；否则写 `No frontend changes`。
- 用户可见改动要更新 reference 与独立 blog JSON。
- 可行时先写 regression tests。
- 如果服务跳过 Devin Review，不要声称它已经运行。
- 只完成部分范围的 issue 保持打开，直到剩余范围完成。
