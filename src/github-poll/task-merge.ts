import { z } from 'zod'
import { INBOX_FENCE_PREFIX } from '../contracts.ts'

const SHA = /^[a-f0-9]{40}$/
const Login = z.object({ login: z.string().min(1) })
const Pull = z.object({
  author: Login,
  state: z.literal('OPEN'),
  isDraft: z.literal(false),
  mergeStateStatus: z.literal('CLEAN'),
  headRefName: z.string(),
  headRefOid: z.string().regex(SHA),
  baseRefName: z.string().min(1),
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
const Checks = z.array(z.object({ bucket: z.literal('pass') })).min(1)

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
}): Promise<{ head: string; base: string } | { refusal: string }> {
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
  if (data.reviewDecision === 'APPROVED') {
    const reviews = Reviews.safeParse(await readJson(['api', `repos/${repo}/pulls/${number}/reviews?per_page=100`]))
    const decisive = new Map<string, { state: string; commit_id: string | null }>()
    if (reviews.success) for (const review of reviews.data) {
      if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) decisive.set(review.user.login.toLowerCase(), review)
    }
    const approvals = [...decisive.values()].filter(review => review.state === 'APPROVED')
    if (!approvals.length || approvals.some(review => review.commit_id !== data.headRefOid)) {
      return { refusal: 'required approvals could not be verified on the current head' }
    }
  }
  if (!Checks.safeParse(await readJson(['pr', 'checks', ...target, '--json', 'bucket'])).success) {
    return { refusal: 'CI checks are missing or not all green' }
  }
  const current = z.object({ headRefOid: z.literal(data.headRefOid), baseRefName: z.literal(data.baseRefName), state: z.literal('OPEN'), isDraft: z.literal(false), mergeStateStatus: z.literal('CLEAN'), reviewDecision: z.literal(data.reviewDecision) })
  if (!current.safeParse(await readJson(['pr', 'view', ...target, '--json', 'headRefOid,baseRefName,state,isDraft,mergeStateStatus,reviewDecision'])).success) {
    return { refusal: 'the PR changed during verification' }
  }
  return { head: data.headRefOid, base: data.baseRefName }
}
