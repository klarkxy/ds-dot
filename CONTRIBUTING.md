# Contributing to ds-dot

## Quickstart

```sh
pnpm install
dsh plugin --profile web add link:/path/to/ds-dot
pnpm watch
```

Run the local CI gate before pushing (`pnpm test` includes `pnpm run check:docs`):

```sh
pnpm typecheck && pnpm test && pnpm build
```

## Branching & PR workflow

- `dev` is the integration branch; `main` holds published releases and hotfixes (`Release guard` and `PR title` enforce branch targeting, version bumps, and Conventional Commits in CI).
- Open feature/fix PRs from `dev` targeting `dev` (not `main`), and merge with a **merge commit** so PR titles become release-notes entries.
- Reference related issues with `Closes #<id>` and keep PRs focused.

## Judgment calls checked in review

### Frontend changes
A PR counts as a frontend change when it alters what a user sees or does in Dorothy’s UI (panel or sidebar) during normal use:
- Embed a real interaction GIF in the PR body recorded from an isolated `dsh web` instance (use `.agents/skills/dsh-web-acceptance/scripts/dsh-qa-harness.js`), state `Recorded on commit <sha>`, and keep GIF files off the Git branch.
- If the only visible change is a failure state that cannot be triggered on demand, skip the GIF, name the state, and point to component tests.
- Otherwise write `No frontend changes` in the PR body.

### GitHub Pages & docs sync
- For user-facing feature PRs, update Dorothy’s Notebook (`docs/posts/<slug>.json`, `docs/recordings/<id>.json`, and `docs/content/catalog.jsonl`, merging into an overlapping post when possible rather than creating fragmented duplicates) and keep `README.md`, `docs/README.zh-CN.md`, `docs/README.ja.md`, and `docs/reference.md` in sync.
- Pure bug fixes without visible behavior changes, internal refactors, and test-only PRs are exempt (`N/A` in the PR checklist).

## Releases

See [docs/releasing.md](docs/releasing.md).
