# Dorothy (`ds-dot`)

**[Dorothy’s Notebook (Site & Live Clips)](https://klarkxy.github.io/ds-dot/)** · [简体中文](docs/README.zh-CN.md) · [日本語](docs/README.ja.md)

[![Dorothy arrives with her suitcase and umbrella](docs/images/dot-arrival.png)](https://klarkxy.github.io/ds-dot/)

**Dorothy (`dot`)** is an always-on sidebar coordinator for **DeepSeek Harness (DSH)**. Hand off tasks in plain language, review clean before/after diffs, let routine checks pass quietly while pausing on high-impact actions, and schedule repeatable workflows.

## Highlights

- **Parallel dispatch & diff review:** Runs non-overlapping tasks concurrently or on isolated branches, checks diffs before reporting, supports line-quoted revisions, and stops after three stalled retries.
- **Clear safety boundaries:** Routine read/test checks run quietly; deletions, pushes, credentials, and uncertain actions pause with confirmation cards. Editing, shell, and plugin tools stay with dispatched tasks.
- **Files & composer:** Attach any file type with non-ASCII filenames preserved; Dorothy reads attachments and explicit paths read-only while directory searches stay in dispatched tasks.
- **Recipes & schedules:** Save repeatable workflows once, trigger them on plain-language schedules, and review restore suggestions when a revised recipe underperforms.
- **Optional watch & integrations:** Lock sensitive settings, poll GitHub issues/PRs/CI via local `gh` (no public URL required), catch fake-running tasks through lifecycle routine checks, and connect Dorothy-only MCP servers with explicit per-tool grants.

## Install

Supports the **DSH 0.2.2 line from `0.2.2-rc.5`** and the **DSH 0.3.0 line from `0.3.0-rc.1`**. Use a Node.js version supported by your DSH version:

```sh
dsh plugin --profile web add ds-dot
```

Restart the profile when prompted and open **Dorothy** in the sidebar.

## Usage

Try asking Dorothy in plain language:

```text
Fix the broken links in these docs and show me the diff before merging.
Check running sessions and tell me if anything is waiting on my approval.
Remind me every weekday at 9:00 AM to check overnight builds.
```

For illustrated guides, [21 live DSH recordings](https://klarkxy.github.io/ds-dot/#clips), and starter prompts, visit **[Dorothy’s Notebook](https://klarkxy.github.io/ds-dot/)**.

## Development

Requires Node.js >= 22, pnpm 10, and Python 3.10+ (for Arena builder tests):

```sh
pnpm install
dsh plugin --profile web add link:/path/to/ds-dot
pnpm watch
```

Run checks before opening a PR:

```sh
pnpm typecheck && pnpm test && pnpm build
```

## Documentation & License

- [Technical Reference](docs/reference.md) — approval modes, hard-stop patterns, profile options, run-health checks, GitHub polling, and upgrade notes
- [Contributing](CONTRIBUTING.md) · [Releasing](docs/releasing.md) · [Notice](NOTICE.md)
- Licensed under [Apache-2.0](LICENSE)
