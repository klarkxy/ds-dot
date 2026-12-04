import { fenceUntrustedBlock } from '../inbox.ts'
import { GITHUB_REPO_RE } from '../settings.ts'
import { CliError, type GhCli, isGhAuthenticationError, redactGithubTokens } from './gh-cli.ts'

const MAX_OUTPUT = 16_000
const FALLBACK = 'Use web_fetch for public data or dispatch a task.'
const TOKEN_ENV_KEYS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'] as const
const REPO_FIELDS = {
  default_branch: '{default_branch}',
  merge_methods: '{allow_merge_commit,allow_squash_merge,allow_rebase_merge}',
} as const
const REVIEW_FIELDS = 'if length < 100 then map(select(.user != null) | {user: {login: .user.login}, state, commit_id}) else {} end'

interface ReadCommand {
  argv(hostname?: string): string[]
  readonly resultExitCodes?: readonly number[]
}

function isRestEndpoint(endpoint: string): boolean {
  if (!/^[a-z0-9%][a-z0-9_.~/%-]*(?:\?[a-z0-9_.~%&=+!$'()*,;:@/?-]*)?$/i.test(endpoint)
    || endpoint.includes('://')) return false
  const path = endpoint.split('?', 1)[0]!
  try {
    const parts = path.split('/').map(segment => decodeURIComponent(segment))
    const branchSegment = /^repos\/[^/]+\/[^/]+\/rules\/branches\/[^/]+$/.test(path) ? 5
      : /^repos\/[^/]+\/[^/]+\/branches\/[^/]+(?:\/protection)?$/.test(path) ? 4 : -1
    return parts[0]?.toLowerCase() !== 'graphql' && parts.every((part, index) =>
      part && !/[\\\x00-\x1f\x7f]|%[a-f0-9]{2}/i.test(part)
      && (!part.includes('/') || index === branchSegment)
      && part.split('/').every(piece => piece && piece !== '.' && piece !== '..'))
  } catch {
    return false
  }
}

function parseReadCommand(input: string | undefined): ReadCommand | undefined {
  let args: unknown
  try {
    args = JSON.parse(input ?? '')
  } catch {
    return undefined
  }
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string' && !/[\x00-\x1f\x7f]/.test(arg))) return undefined
  const [command, subcommand, target, ...flags] = args as string[]
  if (command === 'api') {
    if (!subcommand) return undefined
    const endpoint = subcommand.replace(/^\//, '')
    if (!isRestEndpoint(endpoint)) return undefined
    let jq: string | undefined
    if (args.length !== 2) {
      if (args.length === 3 && target === '--review-fields'
        && /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pulls\/[1-9]\d*\/reviews\?per_page=100$/.test(endpoint)) {
        jq = REVIEW_FIELDS
      } else if (args.length === 4 && target === '--protected-task-branch'
        && /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/branches\?protected=true&per_page=100$/.test(endpoint)
        && /^dot\/task-[a-z0-9-]+$/.test(flags[0]!)) {
        jq = `length >= 100 or any(.[]; .name == ${JSON.stringify(flags[0])})`
      } else {
        if (args.length !== 4 || target !== '--repo-fields' || !/^repos\/[^/]+\/[^/]+$/.test(endpoint)
          || !GITHUB_REPO_RE.test(endpoint.slice(6)) || !Object.hasOwn(REPO_FIELDS, flags[0]!)) return undefined
        jq = REPO_FIELDS[flags[0] as keyof typeof REPO_FIELDS]
      }
    }
    return {
      argv: hostname => ['api', ...(hostname ? ['--hostname', hostname] : []), '--method', 'GET', endpoint, ...(jq ? ['--jq', jq] : [])],
    }
  }

  const prView = command === 'pr' && subcommand === 'view'
  const prChecks = command === 'pr' && subcommand === 'checks'
  const prDiff = command === 'pr' && subcommand === 'diff'
  const issueView = command === 'issue' && subcommand === 'view'
  const runView = command === 'run' && subcommand === 'view'
  if (!prView && !prChecks && !prDiff && !issueView && !runView) return undefined
  if (!target || !/^[1-9][0-9]*$/.test(target)) return undefined

  let repo: string | undefined
  let jsonFields: string[] | undefined
  const seen = new Set<string>()
  const approvedFlags: string[] = []
  for (let i = 0; i < flags.length; i += 1) {
    const flag = flags[i] === '-R' ? '--repo' : flags[i]!
    if (seen.has(flag)) return undefined
    seen.add(flag)
    if (flag === '--repo') {
      repo = flags[++i]
      if (!repo || !GITHUB_REPO_RE.test(repo) || /\/\.{1,2}$/.test(repo)) return undefined
    } else if (flag === '--json' && (prView || prChecks || issueView)) {
      const fields = flags[++i]
      if (!fields || !/^[a-z][a-z0-9]*(?:,[a-z][a-z0-9]*)*$/i.test(fields)) return undefined
      jsonFields = fields.split(',')
    } else if (flag === '--comments' && (prView || issueView)) {
      continue
    } else if ((flag === '--required' && prChecks)
      || ((flag === '--name-only' || flag === '--patch') && prDiff)
      || (flag === '--log-failed' && runView)) {
      approvedFlags.push(flag)
    } else {
      return undefined
    }
  }
  if (!repo || (runView && !seen.has('--log-failed'))) return undefined
  if (jsonFields) {
    if (seen.has('--comments') && !jsonFields.includes('comments')) jsonFields.push('comments')
    approvedFlags.push('--json', jsonFields.join(','))
  } else if (seen.has('--comments')) {
    approvedFlags.push('--comments')
  }
  const repository = repo
  return {
    argv: hostname => [command!, subcommand!, target, '--repo', hostname ? `${hostname}/${repository}` : repository, ...approvedFlags],
    ...(prChecks ? { resultExitCodes: [1, 8] } : {}),
  }
}

function redactOutput(stdout: string): string {
  for (const key of TOKEN_ENV_KEYS) {
    const token = process.env[key]?.trim()
    if (token && token.length >= 6) stdout = stdout.replaceAll(token, '[REDACTED]')
  }
  return redactGithubTokens(stdout)
}

export async function readDotGithub(input: string | undefined, createCli: () => GhCli, signal?: AbortSignal): Promise<string> {
  const command = parseReadCommand(input)
  if (!command) return 'Refused: only GET api, pr view/checks/diff, issue view, and run view --log-failed are allowed with the documented arguments.'

  try {
    const cli = createCli()
    const { stdout } = await cli.exec(command.argv(cli.hostname), signal, command.resultExitCodes)
    const output = redactOutput(stdout)
    const fenced = fenceUntrustedBlock(output.slice(0, MAX_OUTPUT))
    return output.length > MAX_OUTPUT ? `${fenced}\nGitHub output truncated to ${MAX_OUTPUT} characters.` : fenced
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
    const message = error instanceof Error ? error.message : ''
    if (command.resultExitCodes && error instanceof CliError && error.exitCode === 1
      && /^no (?:required )?checks reported on the '[^\r\n]+' branch$/i.test(message)) {
      return fenceUntrustedBlock('[]')
    }
    if (isGhAuthenticationError(error) || /not logged (?:in|into)|set the GH_TOKEN environment variable/i.test(message)) {
      return `Refused: GitHub CLI is not authenticated. ${FALLBACK}`
    }
    if (/\((?:ENOENT|EACCES|ENOEXEC)\)$/.test(message)) return `Refused: GitHub CLI is unavailable. ${FALLBACK}`
    if (message.endsWith('output exceeded buffer limit')) return `Refused: GitHub output exceeded the capture limit. Narrow the read. ${FALLBACK}`
    const code = error instanceof CliError ? error.code : undefined
    const status = code !== undefined && Number.isInteger(code) && code >= 100 && code <= 599 ? ` (HTTP ${code})` : ''
    return `Refused: GitHub request failed${status}. Verify the repository and arguments. ${FALLBACK}`
  }
}
