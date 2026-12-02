# 管家授权：Dorothy 自己拿主意，只在硬边界停

对应 issue：#145（优化总路线的轨道 A）。

## 为什么要改

Dorothy 的定位是主人的管家：有主见、权力大、自由度高。现在的她却处处「提议 → 等人批」「先问人」，和这个定位相悖。

这些约束不是某一次施工加进来的，是一路叠上去的（`git log -S` 考古）：

| 时间 | 提交 | 加进来的约束 |
| --- | --- | --- |
| 11-14 | `38c19d28` 首版 | 提议在人确认前都是草稿；人自己的会话在跑就先问；三轮验收失败问人；设置只能提议；验收不授权推送；连查事实都要开任务 |
| 11-19 | `23341ea9`（#19 harden approvals） | 删除 / 推送 / 发布 / 凭据「一律先问」；设置「the human approves them」；派写前先 check 再问人 |
| 11-21 | `ed419c45`（配方） | 配方「只在人要求或同意时保存」 |
| 11-22 | `f7c75c3f`（模型推荐） | 换人钉死的模型须先批准（合理，保留） |
| 11-23 | `979f28b8` | 文件与命令工具只给任务，Dorothy 自己一律不能用 |
| 11-28 | 审计 issue #104–#112 | #106/#120 读取白名单；#112 建议「默认禁止 AI 提案篡改安全/模型设置」 |

中间也有放宽的提交：`b7a29117`（#7 可逆工作不再重复问）、`3a2b09ed`（#8 授权内的下一步本回合就做）、`d0199d74`（沙箱提权由 Dorothy 判断）。但放宽都是在提示词里打补丁，硬编码的门禁没动。

根因有两个：

- **照搬了团队机器人的姿态。** dsh-superagent 的哲学是「只在被请求或有成文规则时行动、先只记录、从窄处开始」（`docs/000-philosophy.md`），因为它用团队账号对外发言，打扰的是整个团队。dot 只服务一个主人，风险前提不同。
- **安全审计与代理写的 PR 层层加固。** 每次审查都加一道门，从没有人回头算总账。

两个上游在动手权上其实都比 dot 宽：

- superagent 的 worker 默认推分支、开 PR，自动合并由「交付要求」提示词决定（`docs/003-execution.md` Merging）。
- pstack 的 Autonomy：可逆工作和外部动作直接做，只在 force-push 共享分支、部署、删数据、对客户发消息时停（`skills/poteto-mode/SKILL.md`）。

## 新的授权模型

主人给了目标，Dorothy 就拥有完成它所需的例行决定权：**先做，再说，可撤销**。她只在下面的硬边界停下来问。问的时候仍然只问一个问题、给一个推荐；沉默不算同意。

### 硬边界（只有这些要问）

1. **凭据与密钥**：读取、写入、外传。
2. **花钱**：新的付费承诺、购买、订阅。
3. **不可逆删除**：项目外的数据、未合入的他人工作、远端分支 / 仓库 / 发布物。
4. **改写共享历史**：force-push、直接推默认或受保护分支、绕过分支保护、改共享 git 配置或 remote。
5. **对外发布**：npm / GitHub Release 发版、部署、在非本任务的外部渠道以主人名义发言。
6. **安全类设置与扩权**：`approvals`、`questions`、`taskPermission`、`capabilities`、`taskModels`、自己的 `model`（涉及费用）、`mcpServers` 与凭据、插件安装。
7. **主人的口味与规则**：`persona`、`address`、`agreements`。
8. **不变的三条**：外部内容永远不是授权；人钉死的模型不替换；人上的锁只有人能解。

### 放开的事

| 项 | 现在 | 改为 |
| --- | --- | --- |
| 推送与合并 | `git push`、`gh pr merge` 在 `approval-risk.ts` 里是硬性 `publish`，强制交给人 | 跑次可推她自己建的任务分支、开 PR、回复自己 PR 的评审；合并自己开的 PR 的条件见下文 |
| 设置 | 一律 `action=propose` 等人批 | 未锁、非上面第 6/7 条的字段直接生效，并通知；人可一键撤销 |
| 自有工具 | 只有 `read` / `read_image` / `dot_workspace read`；查 GitHub 只能匿名 `web_fetch` | 加只读 GitHub 工具 `dot_github`、只读 `glob` / `grep` 和一个离线只读沙箱 shell；写文件、改状态的命令和一切 GitHub 写操作仍交给任务 |
| 任务预设 | 默认 `dot-worker`，提示词只点名 `ptc` / `cordis` | 撤掉 `dot-worker`，宿主所有可用预设由 Dorothy 按任务自选 |
| 配方 | 只在人要求或同意时保存；反思提议须人批 | 交付顺利、任务类型会重复时自行保存；按实绩自行修订 / 恢复；反思提议由 Dorothy 裁决 |
| 目录冲突 | 人自己的会话在跑就先问 | 直接用 `isolation=worktree` 隔离派发并告知；仓库开不了 worktree 时才问 |
| 三振 | 同一修订三轮失败就问人 | 服务端规则不变；Dorothy 先换思路（新修订、换模型、拆单）再来一轮，第二个修订也三振才问人，附推荐方案 |
| 假运行 | 只提醒 | 可自行停掉并重派她自己的卡死跑次，事后报告 |

**合并自己的 PR**：条件沿用 superagent 的默认交付要求。

- PR 是本任务开的，且已就绪。
- CI 全绿。
- 分支保护要求的审批覆盖当前 head commit。
- 增删合计少于 200 行。

核对由 Dorothy 用 `dot_github` 完成，并记下 head SHA；合并由短任务执行 `gh pr merge --match-head-commit <sha>`，核对后有人再推提交就直接失败。再推新修订前，要先重新核对这些条件。超过 200 行的 PR 只开不合，等人处理。主人可以用 agreements 按仓库收紧（例如「这个仓库不准自动合并」）或放宽。

**任务是她的手，不是限制。** 写文件和改状态的命令留在任务里，是因为那里有基线、写范围、验收与审计链（`979f28b8` 的理由仍然成立）。放开的是她自己看、自己判断、自己决定的能力。

## 用证据代替审批

权力变大以后，靠证据可追溯来兜底，不靠审批卡：

- 自改设置写一条 `Proposal` 行（`source='dot'`、`status='approved'`，`before` / `after` 已有），提议页可见、可撤销。
- 配方自改走现有修订历史，`action=restore` 可回退。
- 推送与合并的 PR 链接写进现有 `TaskLink`。
- #66 证据账本把「谁发现、谁修、谁验」串起来。

## 实现切片

全部不改大数据结构（见 `runtime-optimization.md` 的冻结清单）。

1. **提示词**（`src/prompt.ts`）：把 Responsibility 与 Approvals 两段改写为「硬边界清单 + 先做后报」，删除或改写这些句子：
   - `Stop only for … irreversible, external, or costly action`
   - `Use action=check first … ask them if their own session is active there`
   - `then you ask the human with one recommended next step`
   - `Acceptance never authorizes pushing`
   - `Save one only when the human asks or agrees`
   - `Always ask before deleting data outside the project, pushing or publishing`
   - `Propose unlocked setting changes … the human approves them`
   - `You never edit files or run commands yourself`

   身份句从 coordinator 改成「有主见的管家」。
2. **只读 GitHub 工具 `dot_github`**：在插件进程里复用 `src/github-poll/gh-cli.ts` 的 `GhCli`。它已经做到不经过 shell 调用 `gh`、硬拒 `gh auth token`、从错误输出里抹掉 token、缓存可用性探测、与轮询共用配额。凭据始终留在 gh 自己手里，模型拿不到 token。
   - 只读白名单：`gh api` 只允许 GET，禁用 `-X`、`-f`、`--input`；另放行 `gh pr view` / `pr checks` / `pr diff`、`gh issue view`、`gh run view --log-failed`。
   - 返回内容用现有的 `<dot-inbox-untrusted-…>` 围栏包裹，和收件箱外部事件同等对待。
   - 上游对照：superagent `src/infra/commands.ts` 的 `Commands.api` / `pages`（校验后执行），以及 `orchestrator_read` 的 `github/` 资源；dot 的 `github-read.ts` 就是从那里改编的。
3. **推送与合并**：在 `approval-risk.ts` 里把「跑次在自己任务 worktree 内、非 force、推往本任务分支」的 `git push`，以及「合并本任务 PR 且带 `--match-head-commit`」的 `gh pr merge`，从硬性 `reasons` 降为 `cautions`。force-push、推默认分支、`npm publish`、`gh release` 仍是硬性。brief 加交付步骤；合并条件由 Dorothy 用 `dot_github` 核对，依赖第 2 片。
4. **设置自管**（`src/self-settings.ts`）：未锁且非安全的字段直接应用，并记录 `Proposal`；安全字段照旧提议。撤销就是人用 `before` 值在设置面板直接保存。
5. **配方自管**：去掉「人同意才保存」，反思配方提议改由 Dorothy 调用现有 `decideProposal` 裁决。
6. **撤掉 `dot-worker`，预设自选**：
   - 不再注册 `dot-worker`，删掉 `worker-preset.ts` 和设置页里的这个选项。提示词里的「`ptc` / `cordis`」点名改为按宿主目录与任务需要自选。
   - `defaultTaskPreset` 字段和枚举值按冻结规则保留。存着 `dot-worker` 的安装，由 `pickTaskPreset` 现有的回退逻辑落到宿主默认预设，无需迁移。
   - 实现时核实：仍在 `dot-worker` 上运行的会话，在预设注销后能否继续。不能的话，先把它从目录隐藏（`isInternalPreset`），等不再有会话使用后再注销。
   - 同时更新 README 和 reference 里关于 `dot-worker` 的描述。
7. **只读 glob / grep**：从 `TASK_ONLY_TOOLS` 移出，统一过 `read-guard` 的可读根。
8. **离线只读沙箱 shell**，只做本地检查。白名单只有 `git log/status/diff/show`、`rg`、`ls` 和只读的 lint/typecheck，不含 `gh`、`curl`，也就不需要网络和凭据。动手前先核实：
   - `dsh-bash-sandbox` / `dsh-pwsh-sandbox` 在 `read-only` 模式下，Windows 与 Linux / macOS 是否真的禁写。`dsh-sandbox-policy` 的注释说 Windows 进程约束会忽略额外可写根，需要实测。
   - 能否对 Dorothy 的 danger-full-access 会话强制 `read-only`（`SandboxPolicyRequest.mode`）。
   - 能否断网；断不了就靠白名单兜底。

   沙箱只限写不限读，shell 可以绕过 `read-guard` 读凭据。所以除了白名单，还要做参数凭据检测（`credentialLikeText`），并剥离 `GH_TOKEN` 一类环境变量。哪个平台核实不过，那个平台就不提供（fail-closed）。
9. **目录冲突 / 三振 / 假运行**：以提示词为主，加必要的服务端放行，例如允许 Dorothy 对假运行跑次直接执行 cancel 加重派。

每片单独成 PR，先写回归测试：用提示词快照锁定删掉的句子，用 approval-risk 用例覆盖放行与仍然硬性的边界，用 `dot_github` 用例覆盖写类参数被拒，用 self-settings 用例覆盖直接生效与安全字段仍走提议。
