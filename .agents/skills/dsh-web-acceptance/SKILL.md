---
name: dsh-web-acceptance
description: "启动隔离的 DeepSeek Harness (dsh web) 实例进行前端/插件验收、无头截图与交互 GIF 录制。当需要验证 dsh web 界面或为前端 PR 录制真实交互 GIF 时使用。"
---
# dsh-web-acceptance

使用捆绑脚本 `scripts/dsh-qa-harness.js` 在隔离临时 `DSH_HOME` 中启动 `dsh web` 完成 UI 验收、截图与 GIF 录制。进程隔离、脱敏环境变量、Token 换 Cookie、错误拦截与拒绝 Git 目录输出均已在脚本及 `scripts/dsh-qa-harness.test.js` 中实现。

## 使用步骤

1. 先在待测插件仓库执行 `pnpm typecheck && pnpm test && pnpm build` 生成最新构建产物。
2. 将所有输出（`--out-dir`）与临时 `--scenario` 脚本放在仓库外的系统临时目录：

```sh
node .agents/skills/dsh-web-acceptance/scripts/dsh-qa-harness.js \
  --plugin . \
  --viewport 1440x900 \
  --locale zh-CN \
  --gif-name feature-demo.gif \
  --out-dir <temp-dir>
```

3. 复杂流程使用 `--scenario <temp-dir>/scenario.mjs`，导出 `export async function run({ page, screenshot, captureFrame, assertClean })` 并在结尾调用 `assertClean()`。
4. PR 验收需在正文标注 `Recorded on commit <sha>`，严禁将截图或 GIF 提交到代码分支。
