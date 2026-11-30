# 任务会话等待后原地换模型（#68 可行性结论）

只是研究结论，不落地生产实现。核对的是 DSH `0.2.2-rc.5` 已公开的接口；宿主升级后要重新核对。

## 宿主现在能做的

- **原地换模型是公开能力。** `@deepseek-ai/dsh-agent` 的 `Agent.model.select(selection)` 会替换「下一个模型步」的 provider/model/effort，并以 `model/selection` 事件持久化到会话日志里；`Agent.model.current()` 读出下一步会用的选择。会话控制器也提供 `sessionController.selectModel({ sessionId, provider, model })`，ds-dot 在派发时已经用它给新任务会话选模型（`src/execution.ts` → `host.selectModel`）。
- **保留对话。** 同一个 Session，历史不动；路由变化时，`installModelSelection` 会在该步前插一条模型切换提示，新模型能看到自己是接手的。
- **生效时机是下一步。** `select()` 不会改动已经开始准备的步；运行中途调用，当前这一步仍用旧模型跑完，下一步才换。所以「等待（idle / 后台作业 / 审批）时换」与「running 中途换」在宿主层都允许，区别只是生效点。

## 做不到或不保证的

- **provider cache 不跨模型保留。** 提示缓存按 provider/model 计，换 provider 或换 model 后前缀要在新模型上重新建立；只改 reasoning effort 不改路由时不插切换提示，缓存是否保留取决于 provider。不能承诺「换模型后缓存还在」。
- **没有公开的剩余额度查询。** `@deepseek-ai/dsh-llm` 只有额度耗尽后的错误码（`QUOTA` / `ACCOUNT_QUOTA`，`isQuotaExceededError`），没有「查剩余额度」的接口。ds-dot 在 `src/retry-health.ts` 会把这类错误归为 `budget`，但分类先看 HTTP 429 / 408 / 5xx，同时带 `QUOTA` 与 429 的失败会被当成 `transient`。按 #68 的约定，不做查额度，也不对接私有接口。
- **能力校验归调用方。** `select()` 不检查模型是否可用、是否支持当前会话用到的工具或附件。ds-dot 现有的 `modelCatalog()` 适配只保留 provider、模型 id 和名称，没有工具/附件能力信息；「在允许列表里」不能当作兼容的证据，立项时要先找到能力的来源。

## 如果以后立项，要先定的事

- 触发条件只能基于已发生的事实：任务会话报额度耗尽后进入等待，而不是预测额度。用 `budget` 分类当触发条件前，要先让 `QUOTA` / `ACCOUNT_QUOTA` 错误码优先于 HTTP 状态判定。
- 谁来决定换成什么：沿用任务权限与允许模型列表（`taskPermission` / 允许模型），人点名的模型是 pin，不能被自动替换；没有可替换模型时把选择交给人。
- 与 Arena 推荐（`dot_list_models`）的关系：推荐只给候选，换模型仍要 Dorothy 明确选，或经人确认。
- 记录：切换要写进 run 记录或任务动态，让看板能看出这一轮后半段用的是哪个模型。
