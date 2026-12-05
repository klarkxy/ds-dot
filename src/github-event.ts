import { GITHUB_AUTHOR_ASSOCIATIONS, type GithubAuthorAssociation, type InboxEventInput, type InboxPullRequestState } from './contracts.ts'

const GITHUB_TITLE_MAX = 200
export const GITHUB_SUMMARY_MAX = 500

function flattenText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function clipText(text: string, max: number): string {
  const flat = flattenText(text)
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}

export type GithubEventView = Pick<InboxEventInput, 'type' | 'subject' | 'title' | 'summary' | 'actor' | 'url' | 'headRef' | 'headRepo'> & {
  readonly association?: string | null
}

type GithubDelivery = Pick<InboxEventInput, 'source' | 'sourceId' | 'deliveryId' | 'receivedAt' | 'originSource'>

export function githubSubjectKey(subject: string): string {
  return subject.replace(/^[\w.-]+\/[\w.-]+(?=[#:@]|$)/, repo => repo.toLowerCase())
}

export function finalizeGithubEvent(view: GithubEventView, delivery: GithubDelivery): InboxEventInput {
  const role = view.association?.trim().toUpperCase() as GithubAuthorAssociation
  const pullRequestState = githubPullRequestState(view.type, delivery.receivedAt)
  return {
    ...delivery,
    type: view.type,
    subject: githubSubjectKey(delivery.originSource === 'inbox-github' ? flattenText(view.subject) : view.subject),
    title: clipText(view.title, GITHUB_TITLE_MAX),
    summary: clipText(view.summary, GITHUB_SUMMARY_MAX),
    ...(view.actor ? { actor: view.actor } : {}),
    ...(GITHUB_AUTHOR_ASSOCIATIONS.includes(role) ? { actorRole: role } : {}),
    ...(view.url !== undefined ? { url: view.url } : {}),
    ...(view.headRef ? { headRef: view.headRef } : {}),
    ...(view.headRepo !== undefined ? { headRepo: view.headRepo.toLowerCase() } : {}),
    ...(pullRequestState ? { pullRequestState } : {}),
  }
}

type ThreadEvent =
  | { readonly kind: 'issue'; readonly action: 'opened' | 'reopened' | 'closed' | 'assigned'; readonly assignee?: string }
  | { readonly kind: 'pull'; readonly action: 'opened' | 'reopened' | 'closed' | 'merged' | 'ready_for_review' | 'review_requested'; readonly headSha?: string; readonly baseRef?: string; readonly reviewers?: readonly string[] }
  | { readonly kind: 'conversation'; readonly fallbackTitle: string }
  | { readonly kind: 'inline'; readonly path?: string | null; readonly line?: number | null }
  | { readonly kind: 'review'; readonly state?: string | null; readonly fallbackState: 'submitted' | 'commented' }

interface ThreadFields {
  readonly repo: string
  readonly number?: number
  readonly title?: string
  readonly body?: string | null
  readonly actor?: string
  readonly association?: string | null
  readonly url?: string | null
  readonly headRepo?: string
  readonly headRef?: string
}

export function normalizeGithubThread(input: ThreadFields & ThreadEvent): GithubEventView {
  let type: string
  let fallbackTitle: string
  const body = flattenText(input.body ?? '')
  let summary = body
  switch (input.kind) {
    case 'issue':
      type = `issues.${input.action}`
      fallbackTitle = `issue ${input.action}`
      if (input.action !== 'opened') summary = input.action === 'assigned' && input.assignee ? `assigned to ${input.assignee}` : ''
      break
    case 'pull': {
      type = `pull_request.${input.action}`
      fallbackTitle = `pull request ${input.action}`
      const parts: string[] = []
      if (input.headSha) parts.push(`head ${input.headSha.slice(0, 10)}`)
      if (input.baseRef) parts.push(`→ ${input.baseRef}`)
      if (input.action === 'merged') parts.push('merged')
      if (input.action === 'review_requested' && input.reviewers?.length) parts.push(`review requested from ${[...new Set(input.reviewers)].join(', ')}`)
      if (input.action === 'opened' && body) parts.push(body)
      summary = parts.join(' · ')
      break
    }
    case 'conversation':
      type = 'issue_comment.created'
      fallbackTitle = input.fallbackTitle
      break
    case 'inline':
      type = 'pull_request_review_comment.created'
      fallbackTitle = 'review comment'
      if (input.path) summary = `${input.path}${input.line != null ? `:${input.line}` : ''}${body ? ` — ${body}` : ''}`
      break
    case 'review': {
      const state = input.state?.trim().toLowerCase() || input.fallbackState
      type = `pull_request_review.${state}`
      fallbackTitle = `review ${state}`
      summary = `state ${state}${body ? ` — ${body}` : ''}`
      break
    }
  }
  return {
    type,
    subject: input.number !== undefined ? `${input.repo}#${input.number}` : input.repo,
    title: input.title || fallbackTitle,
    summary,
    actor: input.actor,
    association: input.association,
    url: input.url ?? undefined,
    headRef: input.headRef,
    headRepo: input.headRepo || undefined,
  }
}

function githubPullRequestState(type: string, at: number): InboxPullRequestState | undefined {
  switch (type) {
    case 'pull_request.opened':
    case 'pull_request.reopened': return { state: 'open', type, at }
    case 'pull_request.closed': return { state: 'closed', type, at }
    case 'pull_request.merged': return { state: 'merged', type, at }
    default: return undefined
  }
}

type CiEventFields = Pick<GithubEventView, 'actor' | 'url' | 'headRef' | 'headRepo'> & {
  readonly kind: 'workflow' | 'checks'
  readonly repo: string
  readonly name: string
}

type CiEvent = CiEventFields & (
  | { readonly conclusion: string; readonly headSha?: string; readonly runNumber?: number }
  | { readonly title: string; readonly summary: string }
)

export function normalizeGithubCi(input: CiEvent): GithubEventView {
  const { kind, repo, name, actor, url, headRef, headRepo } = input
  let title: string
  let summary: string
  if ('conclusion' in input) {
    title = `${name} ${input.conclusion}`
    const parts = [`conclusion ${input.conclusion}`]
    if (input.headSha) parts.push(`head ${input.headSha.slice(0, 10)}`)
    if (input.runNumber !== undefined) parts.push(`run #${input.runNumber}`)
    summary = parts.join(' · ')
  } else {
    title = input.title
    summary = input.summary
  }
  return {
    type: kind === 'workflow' ? 'workflow_run.completed' : 'check_suite.completed',
    subject: `${repo}:${kind}:${name}${headRef ? `@${headRef}` : ''}`,
    title, summary, actor, url, headRef, headRepo,
  }
}
