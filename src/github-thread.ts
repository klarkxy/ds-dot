import { GITHUB_AUTHOR_ASSOCIATIONS, type GithubAuthorAssociation, type InboxEventInput, type InboxPullRequestState } from './contracts.ts'
import { normalizeGithubRepo } from './settings.ts'

export const GITHUB_TITLE_MAX = 200
export const GITHUB_SUMMARY_MAX = 500

export function flattenText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function clipText(text: string, max: number): string {
  const flat = flattenText(text)
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}

export function githubAuthorRole(value: string | null | undefined): Pick<InboxEventInput, 'actorRole'> {
  const role = value?.trim().toUpperCase() as GithubAuthorAssociation
  return GITHUB_AUTHOR_ASSOCIATIONS.includes(role) ? { actorRole: role } : {}
}

type ThreadEvent =
  | { readonly kind: 'issue'; readonly action: 'opened' | 'reopened' | 'closed' | 'assigned'; readonly assignee?: string }
  | { readonly kind: 'pull'; readonly action: 'opened' | 'reopened' | 'closed' | 'merged' | 'ready_for_review' | 'review_requested'; readonly headSha?: string; readonly baseRef?: string; readonly reviewers?: readonly string[] }
  | { readonly kind: 'conversation'; readonly fallbackTitle: string }
  | { readonly kind: 'inline'; readonly path?: string | null; readonly line?: number | null }
  | { readonly kind: 'review'; readonly state: string }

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

export function normalizeGithubThread(input: ThreadFields & ThreadEvent): Pick<InboxEventInput,
  'type' | 'subject' | 'title' | 'summary' | 'actor' | 'actorRole' | 'url' | 'headRepo' | 'headRef'> {
  let type: string
  let fallbackTitle: string
  let summary = input.body ?? ''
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
      if (input.action === 'opened' && summary) parts.push(summary)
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
      if (input.path) summary = `${input.path}${input.line != null ? `:${input.line}` : ''} — ${summary}`
      break
    case 'review': {
      const state = input.state.trim().toLowerCase()
      type = `pull_request_review.${state}`
      fallbackTitle = `review ${state}`
      summary = `state ${state}${summary ? ` — ${summary}` : ''}`
      break
    }
  }
  const repo = normalizeGithubRepo(input.repo)
  return {
    type,
    subject: input.number !== undefined ? `${repo}#${input.number}` : repo,
    title: clipText(input.title || fallbackTitle, GITHUB_TITLE_MAX),
    summary: clipText(summary, GITHUB_SUMMARY_MAX),
    ...(input.actor ? { actor: input.actor } : {}),
    ...githubAuthorRole(input.association),
    ...(input.url ? { url: input.url } : {}),
    ...(input.headRef !== undefined ? { headRef: input.headRef } : {}),
    ...(input.headRepo ? { headRepo: input.headRepo.toLowerCase() } : {}),
  }
}

export function githubPullRequestState(type: string, at: number): InboxPullRequestState | undefined {
  switch (type) {
    case 'pull_request.opened':
    case 'pull_request.reopened': return { state: 'open', type, at }
    case 'pull_request.closed': return { state: 'closed', type, at }
    case 'pull_request.merged': return { state: 'merged', type, at }
    default: return undefined
  }
}
