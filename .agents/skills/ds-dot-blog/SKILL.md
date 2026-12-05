---
name: ds-dot-blog
description: "维护桃乐丝（Dorothy / ds-dot）的个人博客式 GitHub Pages（docs/）。当功能或交互 PR 准备合入、需要合并/新增三语博客随笔或登记实机录屏时使用。"
---
# ds-dot-blog

像维护真实个人博客一样同步更新 [`docs/`](../../../docs/index.html)（《桃乐丝的记事本 · Dorothy’s Notebook · ドロシーの手帳》）。机械约束（`docs/content/catalog.jsonl` 双向一致性、日期格式、录屏 `post` 引用有效性、npm 打包白名单）由 `pnpm run check:docs`（`scripts/check-docs.mjs`）自动校验；本文件仅保留判断准则。

## 判断准则

1. **合并旧文优先于新建文章**：强化已有主题（审批、设置、配方、diff、GitHub 联动等）时，直接更新 `docs/posts/<slug>.json` 中对应条目的三语 `excerpt`/`paragraphs` 与真实 PR 合入日期（`YYYY.MM.DD`，东八区），并在 `docs/content/catalog.jsonl` 中维护展示顺序；仅当出现全新产品场景时才新增 `docs/posts/<slug>.json` 并登记到 `docs/content/catalog.jsonl`。
2. **实机录屏归属**：PR 演示 GIF 仅发布到 `docs/demo-assets` 分支（严禁提交到主分支），并在 `docs/recordings/<id>.json` 中登记 `id`、`pr`、`date`、`post`、`file` 与三语 `title`/`desc`，同时将该文件路径追加到 `docs/content/catalog.jsonl`。
3. **配图复用**：优先复用现有 6 张插画（`docs/images/dot-arrival.png` 及 `chibi-*.jpg`）。确需新图时仅以 `docs/images/dot-arrival.png` 作为单一参考图生成 `800×800` JPEG，且不加入 `package.json` 的 `files`。
4. **桃乐丝口吻与反套话**：三语（`zh`/`en`/`ja`）保持自然平实的个人博客口吻，避免营销辞藻与 AI 腔排比；纯内部重构或无可见行为变化的修复可跳过博客更新（PR 清单填 `N/A`）。
