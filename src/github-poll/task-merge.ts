import { z } from 'zod'
import { INBOX_FENCE_PREFIX } from '../contracts.ts'
import type { TaskMerge } from '../approval-risk.ts'

const SHA = /^[a-f0-9]{40}$/
const Login = z.object({ login: z.string().min(1) })
const Branch = z.string().refine(name => name.length > 0 && !name.endsWith('.') && !name.includes('..')
  && !name.includes('@{') && !/[\x00-\x20\x7f~^:?*\[\\]/.test(name)
  && name.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock')))
const Pull = z.object({
  author: Login,
  state: z.literal('OPEN'),
  isDraft: z.literal(false),
  mergeStateStatus: z.literal('CLEAN'),
  headRefName: z.string(),
  headRefOid: z.string().regex(SHA),
  baseRefName: Branch,
  headRepositoryOwner: Login,
  headRepository: z.object({ name: z.string() }),
  reviewDecision: z.enum(['APPROVED', '']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
})
const Reviews = z.array(z.object({
  user: Login,
  state: z.string(),
  commit_id: z.string().regex(SHA).nullable(),
})).max(99)
const Checks = z.array(z.object({ bucket: z.enum(['pass', 'skipping']) })).refine(checks => checks.some(check => check.bucket === 'pass'))
const Rules = z.array(z.object({ type: z.string(), parameters: z.object({
  allowed_merge_methods: z.array(z.string()).optional(),
  required_approving_review_count: z.number().int().nonnegative().optional(),
}).optional() }))
const RepoMethods = z.object({ allow_merge_commit: z.boolean(), allow_squash_merge: z.boolean(), allow_rebase_merge: z.boolean() })

export function githubJson(value: string): unknown {
  const lines = value.split('\n')
  const open = lines.shift()
  if (!open?.startsWith(`<${INBOX_FENCE_PREFIX}`) || lines.pop() !== `</${open.slice(1)}`) return undefined
  try { return JSON.parse(lines.join('\n')) } catch { return undefined }
}

export async function verifyTaskMerge(input: {
  repo: string
  number: number
  branch: string
  lineLimit: number
  read: (args: string[]) => Promise<string>
}): Promise<{ head: string; base: string; method: TaskMerge['method'] } | { refusal: string }> {
  const { repo, number, branch, lineLimit, read } = input
  const target = [String(number), '--repo', repo]
  const readJson = async (args: string[]) => githubJson(await read(args))
  const view = ['pr', 'view', ...target, '--json', 'author,state,isDraft,mergeStateStatus,headRefName,headRefOid,baseRefName,headRepositoryOwner,headRepository,reviewDecision,additions,deletions']
  const [pull, viewer] = await Promise.all([
    readJson(view),
    readJson(['api', 'user']),
  ])
  const identity = Login.safeParse(viewer)
  const pr = Pull.safeParse(pull)
  if (!pr.success || !identity.success) return { refusal: 'GitHub did not verify an open, ready, clean PR and its review status' }
  const data = pr.data
  if (data.headRefName !== branch || `${data.headRepositoryOwner.login}/${data.headRepository.name}`.toLowerCase() !== repo
    || data.author.login.toLowerCase() !== identity.data.login.toLowerCase()) {
    return { refusal: 'the linked PR is not owned by this task branch and GitHub login' }
  }
  if (data.additions + data.deletions >= lineLimit) return { refusal: `the diff is not under ${lineLimit} changed lines` }
  const reviews = Reviews.safeParse(await readJson(['api', `repos/${repo}/pulls/${number}/reviews?per_page=100`, '--review-fields']))
  if (!reviews.success) return { refusal: 'GitHub did not verify the PR reviews' }
  const decisive = new Map<string, { state: string; commit_id: string | null }>()
  for (const review of reviews.data) {
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) decisive.set(review.user.login.toLowerCase(), review)
  }
  if ([...decisive.values()].some(review => review.state === 'CHANGES_REQUESTED')) return { refusal: 'a reviewer has unresolved changes requested' }
  const approvals = [...decisive.values()].filter(review => review.state === 'APPROVED')
  if (approvals.some(review => review.commit_id !== data.headRefOid)) {
    return { refusal: 'required approvals could not be verified on the current head' }
  }
  if (!Checks.safeParse(await readJson(['pr', 'checks', ...target, '--json', 'bucket'])).success) {
    return { refusal: 'CI checks are missing or not all green' }
  }
  const [repoResult, ruleResult] = await Promise.all([
    readJson(['api', `repos/${repo}`, '--repo-fields', 'merge_methods']),
    readJson(['api', `repos/${repo}/rules/branches/${encodeURIComponent(data.baseRefName).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16)}`)}`]),
  ])
  const methods = RepoMethods.safeParse(repoResult)
  const rules = Rules.safeParse(ruleResult)
  if (!methods.success || !rules.success || rules.data.some(rule => rule.type === 'merge_queue')) {
    return { refusal: 'GitHub did not verify an allowed direct merge method' }
  }
  const requiredApprovals = Math.max(data.reviewDecision === 'APPROVED' ? 1 : 0, ...rules.data
    .filter(rule => rule.type === 'pull_request').map(rule => rule.parameters?.required_approving_review_count ?? 0))
  if (approvals.length < requiredApprovals) return { refusal: 'required approvals could not be verified on the current head' }
  const branchEndpoint = `repos/${repo}/branches/${encodeURIComponent(data.baseRefName).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16)}`)}`
  const branchProtection = z.object({ protection: z.object({ enabled: z.boolean() }) }).safeParse(await readJson(['api', branchEndpoint]))
  const classic = branchProtection.success && !branchProtection.data.protection.enabled
    ? false
    : z.object({ required_linear_history: z.object({ enabled: z.boolean() }) })
      .safeParse(await readJson(['api', `${branchEndpoint}/protection`])).data?.required_linear_history.enabled
  const permitted = {
    merge: methods.data.allow_merge_commit && classic === false && !rules.data.some(rule => rule.type === 'required_linear_history'),
    squash: methods.data.allow_squash_merge, rebase: methods.data.allow_rebase_merge,
  }
  const method = (['squash', 'merge', 'rebase'] as const).find(method => permitted[method]
    && rules.data.every(rule => rule.type !== 'pull_request' || (rule.parameters?.allowed_merge_methods?.includes(method) ?? true)))
  if (!method) return { refusal: 'GitHub did not verify an allowed direct merge method' }
  const current = z.object({ headRefOid: z.literal(data.headRefOid), baseRefName: z.literal(data.baseRefName), state: z.literal('OPEN'), isDraft: z.literal(false), mergeStateStatus: z.literal('CLEAN'), reviewDecision: z.literal(data.reviewDecision) })
  if (!current.safeParse(await readJson(['pr', 'view', ...target, '--json', 'headRefOid,baseRefName,state,isDraft,mergeStateStatus,reviewDecision'])).success) {
    return { refusal: 'the PR changed during verification' }
  }
  return { head: data.headRefOid, base: data.baseRefName, method }
}
