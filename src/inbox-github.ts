/**
 * GitHub webhook ingress. The upstream @deepseek-ai/dsh-webhook runtime is an
 * optional host service, so its few shapes are declared here structurally
 * instead of importing the package. The one rule never opens a session.
 * Malformed payloads are dropped and `run` returns null; persist failures
 * retry then reject so a failed write is not treated as an acknowledgement.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { InboxEventInput } from './contracts.ts'
import { clipText, finalizeGithubEvent, normalizeGithubCi, normalizeGithubThread, type GithubEventView } from './github-event.ts'

export interface VerifiedWebhookDelivery {
  readonly kind: string
  readonly source: string
  readonly deliveryId: string
  readonly event: unknown
  readonly receivedAt: number
}

/** Upstream brand; any string is a valid rule id. */
export type WebhookRuleId = string & { readonly __webhookRuleId: unique symbol }

export interface WebhookRule {
  readonly id: WebhookRuleId
  readonly kind: string
  run(delivery: VerifiedWebhookDelivery, signal: AbortSignal): unknown
}

export interface WebhookRuntimeLike {
  register(rule: WebhookRule): () => Promise<void>
}

export const INBOX_RULE_ID = 'ds-dot/inbox' as WebhookRuleId
/** Persist attempts before the ingress treats storage failure as a failed run. */
export const INBOX_PERSIST_ATTEMPTS = 3

type InboxHost = Context & { webhookRuntime?: WebhookRuntimeLike }

interface InboxSubmitter {
  submitInbox(event: InboxEventInput): Promise<unknown>
}

async function persistInboxEvent(
  service: InboxSubmitter,
  event: InboxEventInput,
  deliveryId: string | undefined,
  log?: (message: string) => void,
): Promise<void> {
  let last: unknown
  for (let attempt = 1; attempt <= INBOX_PERSIST_ATTEMPTS; attempt++) {
    try {
      await service.submitInbox(event)
      return
    } catch (error) {
      last = error
      log?.(`dsh-dot: inbox event ${deliveryId} was not stored (attempt ${attempt}/${INBOX_PERSIST_ATTEMPTS}): ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw last instanceof Error ? last : new Error(String(last))
}

export interface InboxIngressOptions {
  /** Return false to ignore webhook deliveries (e.g., when a repo is configured for polling or before handoff watermark). */
  readonly shouldAccept?: (repo: string, receivedAt: number, event: InboxEventInput) => boolean
  readonly onDelivered?: (repo: string, event: InboxEventInput) => Promise<void> | void
}

function repoFromSubject(subject: string): string {
  return (subject.split(/[#@:]/)[0] ?? '').trim().toLowerCase()
}

/**
 * Register the single github rule once the host provides the webhook runtime.
 * `ctx.inject` runs the callback only when the service exists and replays it
 * when the service is replaced; the inner effect's disposer unregisters on
 * unload. No runtime — nothing happens.
 */
export function installInboxIngress(
  ctx: Context,
  service: InboxSubmitter,
  log?: (message: string) => void,
  options?: InboxIngressOptions,
): void {
  if (typeof ctx.inject !== 'function') return
  void ctx.inject(['webhookRuntime'], inboxCtx => {
    inboxCtx.effect(() => {
      let runtime: WebhookRuntimeLike | undefined
      try {
        runtime = (inboxCtx as InboxHost).webhookRuntime
      } catch {
        return () => {}
      }
      if (typeof runtime?.register !== 'function') return () => {}
      return runtime.register({
        id: INBOX_RULE_ID,
        kind: 'github',
        async run(delivery) {
          let event: InboxEventInput | undefined
          try {
            event = normalizeGithub(delivery)
          } catch (error) {
            log?.(`dsh-dot: inbox delivery ${delivery?.deliveryId} could not be handled: ${error instanceof Error ? error.message : String(error)}`)
            return null
          }
          if (event === undefined) return null
          const repo = repoFromSubject(event.subject)
          if (options?.shouldAccept && repo && !options.shouldAccept(repo, event.receivedAt, event)) {
            return null
          }
          await persistInboxEvent(service, event, delivery?.deliveryId, log)
          if (repo) {
            await options?.onDelivered?.(repo, event)
          }
          return null
        },
      })
    }, 'dot.inbox')
  })
}

// ---- normalization ---------------------------------------------------------

const rec = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const str = (value: unknown): string => typeof value === 'string' ? value : ''
const num = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
interface EventCtx { readonly repo: string; readonly sender?: string }

const NOISY_CONCLUSIONS = ['success', 'skipped', 'neutral']

export function normalizeGithub(delivery: VerifiedWebhookDelivery): InboxEventInput | undefined {
  const event = rec(delivery?.event)
  const name = str(event?.name)
  if (!name) return undefined
  const payload = rec(event?.payload)
  const repository = rec(payload?.repository)
  const repo = str(repository?.full_name)
  if (!payload || !repository || !repo) return undefined
  const ctx: EventCtx = { repo, sender: str(rec(payload.sender)?.login) || undefined }
  let view: GithubEventView | undefined
  switch (name) {
    case 'ping':
    case 'check_run':
    case 'star':
    case 'watch':
    case 'fork':
      return undefined
    case 'pull_request': view = pullRequest(payload, ctx); break
    case 'issues': view = issue(payload, ctx); break
    case 'issue_comment': view = issueComment(payload, ctx); break
    case 'pull_request_review_comment': view = reviewComment(payload, ctx); break
    case 'pull_request_review': view = pullRequestReview(payload, ctx); break
    case 'discussion_comment': view = discussionComment(payload, ctx); break
    case 'push': view = push(payload, ctx, repository); break
    case 'workflow_run': view = workflowRun(payload, ctx); break
    case 'check_suite': view = checkSuite(payload, ctx); break
    case 'release': view = release(payload, ctx); break
    default: view = {
      type: str(payload.action) ? `${name}.${str(payload.action)}` : name,
      subject: repo,
      title: repo,
      actor: ctx.sender,
      url: str(repository.html_url) || undefined,
      summary: '',
    }
  }
  if (!view) return undefined
  const sourceId = str(delivery.source)
  const deliveryId = str(delivery.deliveryId)
  if (!sourceId || !deliveryId) return undefined
  const receivedAt = num(delivery.receivedAt) ?? 0
  return finalizeGithubEvent(view, {
    source: str(delivery.kind) || 'github',
    sourceId,
    deliveryId,
    receivedAt,
    originSource: 'inbox-github',
  })
}

function pullRequest(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  const action = str(p.action)
  if (action !== 'opened' && action !== 'reopened' && action !== 'ready_for_review' && action !== 'closed' && action !== 'review_requested') return undefined
  const pr = rec(p.pull_request)
  if (!pr) return undefined
  const reviewers = action === 'review_requested'
    ? [p.requested_reviewer, ...Array.isArray(pr.requested_reviewers) ? pr.requested_reviewers : []]
        .map(row => str(rec(row)?.login)).filter(Boolean)
    : undefined
  return normalizeGithubThread({
    kind: 'pull', action: action === 'closed' && pr.merged === true ? 'merged' : action,
    repo: ctx.repo, number: num(pr.number) ?? num(p.number), title: str(pr.title), body: str(pr.body),
    actor: ctx.sender, association: ctx.sender === str(rec(pr.user)?.login) ? str(pr.author_association) : undefined,
    url: str(pr.html_url) || undefined, headSha: str(rec(pr.head)?.sha), baseRef: str(rec(pr.base)?.ref), reviewers,
    ...pullHead(pr),
  })
}

function issue(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  const action = str(p.action)
  if (action !== 'opened' && action !== 'reopened' && action !== 'closed' && action !== 'assigned') return undefined
  const row = rec(p.issue)
  if (!row) return undefined
  return normalizeGithubThread({
    kind: 'issue', action, repo: ctx.repo, number: num(row.number) ?? num(p.number), title: str(row.title),
    body: str(row.body), actor: ctx.sender, url: str(row.html_url) || undefined,
    association: ctx.sender === str(rec(row.user)?.login) ? str(row.author_association) : undefined,
    assignee: str(rec(p.assignee)?.login) || str(rec(row.assignee)?.login),
  })
}

function issueComment(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  if (str(p.action) !== 'created') return undefined
  const row = rec(p.issue)
  const comment = rec(p.comment)
  if (!row || !comment) return undefined
  const onPr = rec(row.pull_request) !== undefined
  return normalizeGithubThread({
    kind: 'conversation', fallbackTitle: onPr ? 'pull request comment' : 'issue comment',
    ...threadCommentFields(p, ctx, row, comment),
  })
}

function pullHead(pr: Record<string, unknown>) {
  const head = rec(pr.head)
  return { headRef: str(head?.ref) || undefined, headRepo: str(rec(head?.repo)?.full_name) }
}

function threadCommentFields(p: Record<string, unknown>, ctx: EventCtx, thread: Record<string, unknown>, comment: Record<string, unknown>) {
  return {
    repo: ctx.repo, number: num(thread.number) ?? num(p.number), title: str(thread.title), body: str(comment.body),
    actor: str(rec(comment.user)?.login) || ctx.sender, association: str(comment.author_association), url: str(comment.html_url) || undefined,
  }
}

function reviewComment(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  if (str(p.action) !== 'created') return undefined
  const pr = rec(p.pull_request)
  const comment = rec(p.comment)
  if (!pr || !comment) return undefined
  return normalizeGithubThread({
    kind: 'inline', path: str(comment.path), line: num(comment.line) ?? num(comment.original_line),
    ...threadCommentFields(p, ctx, pr, comment), ...pullHead(pr),
  })
}

function pullRequestReview(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  if (str(p.action) !== 'submitted') return undefined
  const review = rec(p.review)
  const pr = rec(p.pull_request)
  if (!review || !pr) return undefined
  return normalizeGithubThread({
    kind: 'review', state: str(review.state), fallbackState: 'submitted',
    ...threadCommentFields(p, ctx, pr, review), ...pullHead(pr),
  })
}

function discussionComment(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  if (str(p.action) !== 'created') return undefined
  const discussion = rec(p.discussion)
  const comment = rec(p.comment)
  if (!discussion || !comment) return undefined
  const number = num(discussion.number)
  return {
    type: 'discussion_comment.created',
    subject: `${ctx.repo}:discussion#${number ?? ''}`,
    title: str(discussion.title) || 'discussion comment',
    actor: str(rec(comment.user)?.login) || ctx.sender,
    association: str(comment.author_association),
    url: str(comment.html_url) || undefined,
    summary: str(comment.body),
  }
}

function push(p: Record<string, unknown>, ctx: EventCtx, repository: Record<string, unknown>): GithubEventView | undefined {
  const ref = str(p.ref)
  const defaultBranch = str(repository.default_branch)
  if (!defaultBranch || ref !== `refs/heads/${defaultBranch}`) return undefined
  const commits = Array.isArray(p.commits) ? p.commits : []
  if (commits.length === 0) return undefined
  const head = rec(p.head_commit)
  const firstLine = (value: unknown) => str(value).split(/\r?\n/)[0] ?? ''
  const messages = commits.map(row => clipText(firstLine(rec(row)?.message), 80)).filter(Boolean)
  const n = commits.length
  const headTitle = head ? firstLine(head.message) : ''
  return {
    type: 'push',
    subject: `${ctx.repo}@${ref}`,
    title: headTitle || `${n} commit${n === 1 ? '' : 's'} to ${defaultBranch}`,
    actor: str(rec(p.pusher)?.name) || ctx.sender,
    url: str(p.compare) || str(head?.url) || undefined,
    summary: `${n} commit${n === 1 ? '' : 's'}${messages.length ? `: ${messages.slice(0, 5).join(' · ')}` : ''}`,
  }
}

function workflowRun(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  if (str(p.action) !== 'completed') return undefined
  const run = rec(p.workflow_run)
  if (!run) return undefined
  const conclusion = str(run.conclusion)
  if (!conclusion || NOISY_CONCLUSIONS.includes(conclusion)) return undefined
  return normalizeGithubCi({
    kind: 'workflow', repo: ctx.repo, name: str(run.name) || 'workflow', conclusion,
    headSha: str(run.head_sha), runNumber: num(run.run_number),
    headRef: str(run.head_branch) || undefined, headRepo: str(rec(run.head_repository)?.full_name) || undefined,
    actor: str(rec(run.actor)?.login) || ctx.sender, url: str(run.html_url) || undefined,
  })
}

function checkSuite(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  if (str(p.action) !== 'completed') return undefined
  const suite = rec(p.check_suite)
  if (!suite) return undefined
  const conclusion = str(suite.conclusion)
  if (!conclusion || NOISY_CONCLUSIONS.includes(conclusion)) return undefined
  // check_suite has no head_repository; the linked PR's head repo is the fork hint.
  const suitePrs = Array.isArray(suite.pull_requests) ? suite.pull_requests : []
  return normalizeGithubCi({
    kind: 'checks', repo: ctx.repo, name: str(rec(suite.app)?.name) || 'checks', conclusion,
    headSha: str(suite.head_sha), headRef: str(suite.head_branch) || undefined,
    headRepo: str(rec(rec(rec(suitePrs[0])?.head)?.repo)?.full_name) || undefined,
    actor: ctx.sender, url: str(suite.html_url ?? suite.url) || undefined,
  })
}

function release(p: Record<string, unknown>, ctx: EventCtx): GithubEventView | undefined {
  if (str(p.action) !== 'published') return undefined
  const row = rec(p.release)
  if (!row) return undefined
  const tag = str(row.tag_name)
  return {
    type: 'release.published',
    subject: `${ctx.repo}:release:${tag || str(row.name) || 'release'}`,
    title: str(row.name) || tag || 'release',
    actor: ctx.sender,
    url: str(row.html_url) || undefined,
    summary: str(row.body),
  }
}
