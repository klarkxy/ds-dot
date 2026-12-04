import { describe, expect, it, vi } from 'vitest'
import { GhCli, type ExecFileRunner } from './gh-cli.ts'
import { readDotGithub } from './dot-github.ts'

const json = (...args: string[]) => JSON.stringify(args)

describe('dot_github', () => {
  it('projects merge methods before capture and truncation', async () => {
    const selected = { allow_merge_commit: true, allow_squash_merge: false, allow_rebase_merge: true }
    const full = { ...selected, parent: { description: 'x'.repeat(16_001) } }
    const cli = new GhCli({ exec: async (_file, argv) => ({
      stdout: JSON.stringify(argv.includes('{allow_merge_commit,allow_squash_merge,allow_rebase_merge}') ? selected : full), stderr: '',
    }) })
    expect(await readDotGithub(json('api', 'repos/acme/widgets'), () => cli)).toContain('truncated')
    const result = await readDotGithub(json('api', 'repos/acme/widgets', '--repo-fields', 'merge_methods'), () => cli)
    expect(result).toContain(JSON.stringify(selected))
    expect(result).not.toContain('truncated')
  })
  it.each([
    [['api', 'repos/acme/widgets/pulls?state=open'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets/pulls?state=open']],
    [['api', 'repos/acme/widgets', '--repo-fields', 'default_branch'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets', '--jq', '{default_branch}']],
    [['api', 'repos/acme/widgets/branches?protected=true&per_page=100', '--protected-task-branch', 'dot/task-abc'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets/branches?protected=true&per_page=100', '--jq', 'length >= 100 or any(.[]; .name == "dot/task-abc")']],
    [['api', 'repos/acme/widgets/pulls/42/reviews?per_page=100', '--review-fields'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets/pulls/42/reviews?per_page=100', '--jq', 'if length < 100 then map(select(.user != null) | {user: {login: .user.login}, state, commit_id}) else {} end']],
    [['api', 'repos/acme/widgets/contents/docs/a%20b.md?ref=topic%2Fdocs'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets/contents/docs/a%20b.md?ref=topic%2Fdocs']],
    [['api', 'repos/acme/widgets/rules/branches/dot%2Ftask-abc'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets/rules/branches/dot%2Ftask-abc']],
    [['api', 'repos/acme/widgets/rules/branches/release%2F1.2%2Bhotfix'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets/rules/branches/release%2F1.2%2Bhotfix']],
    [['api', 'repos/acme/widgets/rules/branches/%E5%8F%91%E5%B8%83'], ['api', '--hostname', 'github.example.com', '--method', 'GET', 'repos/acme/widgets/rules/branches/%E5%8F%91%E5%B8%83']],
    [['pr', 'view', '5', '-R', 'acme/widgets', '--json', 'number,headRefOid'], ['pr', 'view', '5', '--repo', 'github.example.com/acme/widgets', '--json', 'number,headRefOid']],
    [['pr', 'view', '5', '-R', 'acme/widgets', '--comments', '--json', 'title'], ['pr', 'view', '5', '--repo', 'github.example.com/acme/widgets', '--json', 'title,comments']],
    [['pr', 'checks', '5', '--repo', 'acme/widgets', '--required'], ['pr', 'checks', '5', '--repo', 'github.example.com/acme/widgets', '--required']],
    [['pr', 'diff', '5', '--repo', 'acme/widgets', '--name-only'], ['pr', 'diff', '5', '--repo', 'github.example.com/acme/widgets', '--name-only']],
    [['issue', 'view', '5', '--repo', 'acme/widgets', '--comments'], ['issue', 'view', '5', '--repo', 'github.example.com/acme/widgets', '--comments']],
    [['issue', 'view', '5', '--repo', 'acme/widgets', '--json', 'title,comments', '--comments'], ['issue', 'view', '5', '--repo', 'github.example.com/acme/widgets', '--json', 'title,comments']],
    [['run', 'view', '5', '--log-failed', '--repo', 'acme/widgets'], ['run', 'view', '5', '--repo', 'github.example.com/acme/widgets', '--log-failed']],
  ])('passes only validated reads to gh: %j', async (input, expected) => {
    const exec = vi.fn<ExecFileRunner>(async () => ({ stdout: 'result', stderr: '' }))
    const cli = new GhCli({ hostname: 'github.example.com', exec })
    const signal = new AbortController().signal
    expect(await readDotGithub(json(...input), () => cli, signal)).toMatch(/^<(dot-inbox-untrusted-[^>]+)>\nresult\n<\/\1>$/)
    expect(exec).toHaveBeenCalledExactlyOnceWith('gh', expected, expect.objectContaining({ signal, shell: false }))
  })

  it.each([
    ['pr', 'merge', '5'], ['pr', 'create'], ['issue', 'comment', '5'], ['auth', 'token'], ['auth', 'status', '--show-token'],
    ['api', '-X', 'POST', 'user'], ['api', 'user', '--method=GET'], ['api', 'user', '-XPATCH'],
    ['api', 'user', '-f', 'a=b'], ['api', 'user', '-Fa=@/secret'], ['api', 'user', '--input=/secret'],
    ['api', 'user', '--raw-field=a=b'], ['api', 'user', '--field=a=@/secret'],
    ['api', 'user', '--header', 'X-HTTP-Method-Override: DELETE'], ['api', 'user', '--verbose'],
    ['api', 'user', '--hostname=other.example'], ['api', 'user', '--template', '{{.}}'],
    ['api', 'repos/acme/widgets', '--repo-fields', '.'], ['api', 'user', '--repo-fields', 'merge_methods'],
    ['api', 'https://other.example/user'], ['api', '//other.example/user'], ['api', '{owner}/{repo}'],
    ['api', 'repos/acme/widgets/%2e%2e'], ['api', 'repos/acme/widgets/../issues'], ['api', 'graphql?query=mutation'],
    ['api', 'repos/acme/widgets/%252e%252e'], ['api', 'repos/acme/widgets/a%2fb'], ['api', 'repos/acme/widgets/a%5Cb'],
    ['api', 'repos/acme/widgets/a%00b'], ['api', 'repos/acme/widgets/a%zz'], ['api', 'graph%71l?query=mutation'],
    ['api', 'repos/acme/widgets?next=https://other.example/user'],
    ['pr', 'view', '5', '--repo', 'other.example/acme/widgets'], ['pr', 'view', '5', '--repo', 'acme/widgets', '--web'],
    ['pr', 'checks', '5', '--repo', 'acme/widgets', '--watch'], ['run', 'view', '5', '--repo', 'acme/widgets'],
    ['issue', 'view', '5'], ['issue', 'view', '5', '--repo', '--help'], ['pr', 'view', '5', '--repo', 'acme/widgets', '--json', '--web'],
  ])('rejects unapproved argv without constructing a client: %j', async (...args) => {
    const cli = vi.fn<() => GhCli>()
    expect(await readDotGithub(json(...args), cli)).toMatch(/^Refused:/)
    expect(cli).not.toHaveBeenCalled()
  })

  it('fails closed on malformed argv without echoing it', async () => {
    const cli = vi.fn<() => GhCli>()
    for (const args of [undefined, 'api user', '[1]', '["", "PRIVATEMARKER"]']) {
      const output = await readDotGithub(args, cli)
      expect(output).toMatch(/^Refused:/)
      expect(output).not.toContain('PRIVATEMARKER')
    }
    expect(cli).not.toHaveBeenCalled()
  })

  it('redacts credentials before truncation, always closes the fence, and discards stderr', async () => {
    vi.stubEnv('GH_TOKEN', '  fixture-value-not-in-token-patterns  ')
    vi.stubEnv('GITHUB_TOKEN', ' short ')
    try {
      const cli = new GhCli({ exec: async () => ({
        stdout: 'ghp_fixture987 github_pat_fixture456 fixture-value-not-in-token-patterns\nshort\n' + 'x'.repeat(18_000) + 'end of original',
        stderr: 'discarded stderr',
      }) })
      const output = await readDotGithub(json('api', 'user'), () => cli)
      expect(output).toContain('\nshort\n')
      expect(output).toMatch(/^<(dot-inbox-untrusted-[^>]+)>\n\[REDACTED\] \[REDACTED\] \[REDACTED\][\s\S]+<\/\1>\n[^\n]*truncated/i)
      for (const text of ['ghp_fixture987', 'github_pat_fixture456', 'fixture-value-not-in-token-patterns', 'discarded stderr', 'end of original']) {
        expect(output).not.toContain(text)
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([1, 8])('returns fenced pr checks output with exit status %s', async (code) => {
    const cli = new GhCli({ exec: async () => {
      throw Object.assign(new Error('gh reported failed or pending checks'), { code, stdout: 'build\tfail', stderr: 'not for tool output' })
    } })
    const output = await readDotGithub(json('pr', 'checks', '5', '--repo', 'acme/widgets'), () => cli)
    expect(output).toMatch(/^<(dot-inbox-untrusted-[^>]+)>\nbuild\tfail\n<\/\1>$/)
  })

  it.each(['', 'required '])('returns a fenced empty list when no %schecks are reported', async (required) => {
    const cli = new GhCli({ exec: async () => {
      throw Object.assign(new Error('gh reported no checks'), { code: 1, stderr: `no ${required}checks reported on the 'topic' branch\n` })
    } })
    const args = json('pr', 'checks', '5', '--repo', 'acme/widgets', ...(required ? ['--required'] : []))
    expect(await readDotGithub(args, () => cli)).toMatch(/^<(dot-inbox-untrusted-[^>]+)>\n\[\]\n<\/\1>$/)
    expect(await readDotGithub(json('api', 'user'), () => cli)).toMatch(/^Refused: GitHub request failed/)
  })

  it.each([
    [{ code: 'ENOENT' }, /GitHub CLI is unavailable/],
    [{ code: 1, stderr: 'To get started with GitHub CLI, please run:  gh auth login' }, /not authenticated/],
    [{ code: 1, stderr: 'gh: Bad credentials (HTTP 401)' }, /not authenticated/],
    [{ code: 1, stderr: 'gh: PRIVATEERROR (HTTP 404)' }, /GitHub request failed \(HTTP 404\)/],
    [{ code: 1, stderr: 'remote text PRIVATEERROR', stdout: 'PRIVATERESULT' }, /request failed/],
    [{ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }, /output exceeded.*limit/],
  ])('reports execution failures without probing or leaking raw output', async (error, message) => {
    const exec = vi.fn<ExecFileRunner>(async () => {
      throw Object.assign(new Error('PRIVATEERROR'), error)
    })
    const output = await readDotGithub(json('api', 'user'), () => new GhCli({ exec }))
    expect(output).toMatch(message)
    expect(output).toMatch(/web_fetch/)
    expect(output).not.toMatch(/PRIVATEERROR|PRIVATERESULT/)
    expect(exec).toHaveBeenCalled()
    expect(exec.mock.calls.map(([, args]) => args)).toEqual(
      exec.mock.calls.map(() => ['api', '--method', 'GET', 'user']),
    )
  })
})
