# 桃乐丝（`ds-dot`）

**[桃乐丝的记事本（项目站点与实机录屏）](https://klarkxy.github.io/ds-dot/)** · [English](../README.md) · [日本語](README.ja.md)

[![桃乐丝拎着行李箱和雨伞来到工作区门口](images/dot-arrival.png)](https://klarkxy.github.io/ds-dot/)

**桃乐丝（`dot`）** 是 **DeepSeek Harness（DSH）** 侧栏里的常驻搭档。用日常说话的方式交给她多件事，她会自己核对完改动再摆出前后对比；小确认直接放行，涉及大事一定会停下来等你点头。

> **看详细图文与实机录屏：** 欢迎前往 **[桃乐丝的记事本](https://klarkxy.github.io/ds-dot/)** 浏览个人日记、查看 [17 段完整实机录屏](https://klarkxy.github.io/ds-dot/#clips)，以及复制 [上手常用句子](https://klarkxy.github.io/ds-dot/#about)。

## 安装

需要 **DSH `0.2.2-rc.5` 及以上版本**（尝鲜预发布版可用 `ds-dot@next`）：

```sh
dsh plugin --profile web add ds-dot
```

按提示重启 profile，打开侧栏 **桃乐丝** 就可以直接聊（也可以把截图或文件拖进去），例如：

```text
帮我查一下这组文档里的失效链接并修好，改完让我看前后对比。
看一眼正在跑的任务里，有没有哪一件需要我拍板的。
每个工作日早上 9 点提醒我看过夜构建。
```

## 特点

- **并行干活与对照验收：** 互不冲突的事会同时推进，或开临时分支隔离改动（既可基于当前检出，也能直接从 PR 或远端引用拉出隔离分支，改完选择保留分支或丢弃，不误合回当前工作区）；汇报前先自己检查一遍，验收时哪行不对可以直接圈出来退回，卡住三次会主动停下找你商量。
- **任务预设与后台等待：** 可选的 `dot-worker` 任务预设会用跨平台沙盒 shell 跑命令，前台命令超过 15 秒会自动转进后台；模型重试或后台任务仍在推进时，桃乐丝会安静等待，最后只发一条完成汇总，不误报空闲。
- **输入卡片与文件交接：** 输入框是一张圆角卡片，“+”菜单和圆形发送/停止键保持简洁；可附加任意类型文件（不只图片），中文等非 ASCII 文件名不丢字。桃乐丝可用只读文件工具读取附件，以及注册工作区、任务目录和她自己的主目录中的文件；目录搜索（`glob`/`grep`）只归派出去的任务，凭据路径仍拒绝，Word/PDF 通过可选 Office 技能读取。
- **边界清楚，有事先问：** 看文件、跑本地测试直接过；碰到删文件、外发推送、敏感凭据或拿不准的情况一定弹卡确认，哪怕面板收着也会在侧栏或桌面提醒你。改文件、跑命令、装插件这类工具只归派出去的任务，桃乐丝自己不用。改她自己时，链接进来的开发目录会先在临时工作树里改、你合并后再重建（旧 `lib/` 备份在 `~/.dsh/dot/self-upgrade`）；插件市场装的那份她不会去动。
- **配方与定时：** 桃乐丝可以把跑顺的重复任务存成配方，按实际结果修改或恢复旧版，并在事后告诉你。已有的定时提醒可以直接启动指定配方。
- **习惯上锁、巡检与 GitHub 轮询：** 可以在高级页的锁定清单里集中锁住不想被提议改动的设置项；在「待确认」一页统一审批设置、配方和插件安装提案（安装申请重启后仍在）；无需公网回调即可通过本机 `gh` 轮询议题、PR、评论与 CI（默认不启用任何仓库）；内置 **Run Watchdog** 巡检防空转（默认 `observe` 仅记信号、零模型调用，可在上下文诊断页复核误报并校准 14 天误报率）；插件额外工具默认全关，也可按需搭配 `@klarkxy/dsh-dev-index`、`@klarkxy/dsh-model-picker` 或实时推送 `@deepseek-ai/dsh-webhook`。
- **桃乐丝专属 MCP 服务：** 在「工具」页接入 DeepWiki、GitHub、Context7 等远程服务或自建服务——只挂载给桃乐丝一个人用，接入后仍要在下方显式授权，工具才会生效。

## 更多资料

- [桃乐丝的记事本（GitHub Pages）](https://klarkxy.github.io/ds-dot/) — 图文日记、[实机录屏](https://klarkxy.github.io/ds-dot/#clips) 与 [上手提示词](https://klarkxy.github.io/ds-dot/#about)
- [进阶参考文档](reference.md) — 审批模式、高危拦截清单、Profile 配置、Run Watchdog 与误报校准、本机 `gh` 轮询与 Webhook 说明及升级提示
- [参与贡献](https://github.com/klarkxy/ds-dot/blob/main/CONTRIBUTING.md) · [发布流程](https://github.com/klarkxy/ds-dot/blob/main/docs/releasing.md) · [Apache-2.0 协议](../LICENSE)
