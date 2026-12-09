/**
 * dot's orchestration core: owns the ledger, the pending requests, the
 * wake-up batches and the chain of session segments dot's conversation runs
 * in, and implements every tool and RPC on top of {@link DotHost}. The plugin
 * entry wires host events into it; the preset child plugin exposes its
 * operations as model tools.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { APPROVAL_DETAIL_LIMIT, approvalNotice, isTaskMergeCommand, taskMergeCommand, taskPushRemote, type TaskMerge } from './approval-risk.ts'
import type { IntendedRunPermission } from './approval-safe-auto.ts'
import { createTwoFilesPatch } from 'diff'
import { writerPrior, gitlinkOverBaselineFiles, contributionGap, reportBullet, deliveryScope, deliveryWriter, rebaseSnapshotPath, scopePathMatcher, type DeliverySubject, type SubjectLook } from './acceptance.ts'
import { captureScopeAsync, defaultIgnoreCover, deliveryIgnoredPaths, foldRel, gitIgnoredPathsAsync, ignoreCovered, isLinkReason, isSnapshotSymlinkPlaceholder, isUnmergedLinkReason, pruneSnapshots, readManifest, readSnapshotEntry, readSnapshotFile, readSnapshotNode, readSnapshotRegular, relativePath, saveSnapshot, scanScope, scanScopeAsync, snapshotFilter, snapshotGitlinkPaths, snapshotIndexedLinkPaths, snapshotScopeTarget, snapshotSymlinkPlaceholderPaths, baselineCaptures, wipeArtifacts, SnapshotError, SnapshotGitIndexError, SnapshotSourceError, type SnapshotExclusion, type SnapshotFile, type SnapshotNode } from './artifacts.ts'
import { attentionItems } from './board-groups.ts'
import { renderBrief, renderSupplement, runTitle } from './brief.ts'
import { bindRunSession, cancelWork, countRelayInserts, finishWork, launchReservedRun, observeRun, reconcileRun, supplementRun } from './execution.ts'
import { detectWorkspaceRoot } from './git-root.ts'
import { dshHomeDir } from './dsh-home.ts'
import { expandHome } from './read-guard.ts'
import { commitDelivery, committedDeliveryPaths, createTaskWorktree, deliveryRef, listTaskWorktrees, mergeInto, removeCleanDeliveryWorktree, removeSettledTaskWorktree, removeTaskWorktree, runGit, sanitizeRemoteDisplay, taskWorktreeRoot, type GitRunner, type TaskWorktree } from './git-worktree.ts'
import { clearSelfUpgradeJournal, defaultSelfBuild, insideOrEqual, libHashOf, realpathOrResolve, restoreSelfUpgradeLib, writeSelfUpgradeJournal, type SelfBackup, type SelfInstall, type SelfUpgradeMarker } from './self-root.ts'
import {
  WRITE_PATHS_EXAMPLE, artifactName, constraintList, jsonArray,
  occupantOf, pathScope, plannedOccupant, plannedScope, requirementList, samePathList,
  stepList, verifyRefusal,
} from './work-actions.ts'
import { absoluteScopePath, canonicalPath, onDiskPath, changeIsTerminal, DEFAULT_RUN_ORIGIN, MAX_COMPLETED_CHANGES, InputShapeError, inputContractError, isSameOrChildPath, occupantsConflict, physicalPath, relativePhysicalPath, runCostTotals, runIsTerminal, samePhysicalPath, scopeWrites, type ChangeRecord, type Constraint, type Occupant, type Requirement, type RootHint, type RunOrigin, type RunRecord, type TaskIsolation, type WorkRefusal, type WriteScope } from './work.ts'
import type { ShownView, ViewAnswer } from '@klarkxy/dsh-deep-view/contracts'
import { GITHUB_AUTHOR_ASSOCIATIONS } from './contracts.ts'
import { DotCards, cardAnswerText, type DotCardRecord } from './card-state.ts'
import { checkChatImages, type ChatImage } from './chat-images.ts'
import { CHAT_FILE_RECEIPT_LIMIT, CHAT_FILE_RECEIPT_TTL_MS, checkChatFileData, checkChatFileIds, checkChatFileRef, fileName, type ChatFileReceipt, type ChatFileRef } from './chat-files.ts'
import { approvalDisplay, parseNotice } from './chat-format.ts'
import { cardText } from './cards.ts'
import { NoticeBatcher, formatNotices, formatNoticeDisplay, realTimer, type Notice, type Timer } from './batcher.ts'
import { NoticeReadLedger, readBatches, readOutcome, type NoticeBatch, type NoticeBatchRef } from './notice-reads.ts'
import { ZERO_USAGE, addUsage, combineUsage, netSegmentUsage, totalUsage, usageFromEvents } from './context.ts'
import { parseEvidenceRef, PRESET_ID, TOOL, type AttentionView, type BoardView, type DotContextSections, type DotContextUsage, type DotContextView, type FactoryResetPreview, type FactoryResetResult, type InboxEventInput, type InboxRecord, type InboxSubmitResult, type KeepaliveInfo, type KnowledgeView, type ModelChoice, type PendingKind, type PendingQuestionItem, type Proposal, type ProposalView, type RecipeBody, type RecipeProposalPatch, type RecipeProposalView, type RecipeRecord, type ReflectionRun, type RolloverReason, type RuleConfig, type TaskPermission, type TrajectoryView } from './contracts.ts'
import { SUMMARY_INSTRUCTION, SUMMARY_MAX_TOKENS, buildHandoff, type Handoff } from './handoff.ts'
import { READ_ROWS_DEFAULT, READ_ROWS_MAX, SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, SEARCH_SESSIONS_MAX, formatRead, formatSearch, historyRows, queryTerms, searchRows, windowRows, type SessionHits } from './history.ts'
import { InboxLedger, fenceUntrusted, inboxNotice, memoryInboxTable } from './inbox.ts'
import { type DotHost, type WorkspaceRow } from './host.ts'
import { clip, ledgerSummary } from './ledger.ts'
import { applyLinkEvent, inboxBackfillOrder, linkMatchesSubject, makeTaskLink, parseLinkRef, scanReportLinks, taskLinkId } from './links.ts'
import { directoriesConflict } from './lock.ts'
import { IdleChecker, idleCandidates } from './idle-check.ts'
import { ACCEPTED_DELIVERY_HINT, IDLE_SILENCE_HINT } from './task-hints.ts'
import { AutoUpdater, type PluginManagerLike, type UpdateStatus } from './auto-update.ts'
import { DOT_TRACE, emitDotTrace, type DotTraceInput } from './trace.ts'
import type { RunAccess, RunKind, ChangePriority, TaskLink } from './contracts.ts'
import { KnowledgeError, agreementEntriesFromText, agreementNotesBlock, agreementsSection, applyAgreementEdit, applyCognitionEdit, applyCognitionOps, checkModelWrites, cognitionSection, cognitionWithActive, filterCognitionEntries, matchEntry, normalizeEntry, parseCognitionOps, parseKnowledgeEdit, sameEntries } from './memory.ts'
import { COGNITION_PROMPT_ENTRIES_DEFAULT, type AgreementEntry, type CognitionEntry, type KnowledgeEdit } from './contracts.ts'
import { deliverPeer, guardRunWriteTool, PeerLedger, refreshChildSeals, sealChildSession, type PeerSendInput } from './peer.ts'
import { PendingHub, type PendingAnswer } from './pending.ts'
import { personaSection } from './persona.ts'
import { goalRequirements, mergedRecipeBody, mergeRecipeOutcomes, recipeBody, recipeBodyAt, recipeRequirements, recipeRevisionStats, recipeStatsLine, recipeVersionAt, requirementsFollowGoal, reviseRecipe as reviseRecipeRecord, sameRecipeBody, upsertRecipeOutcome, type LiveRecipeChange } from './recipes.ts'
import { ReflectionRunner, reflectionCognitionLine } from './reflection.ts'
import { ReminderClock } from './reminders.ts'
import { routeRequest } from './rules.ts'
import { ScheduleInputError, describeTiming, onceDelivered, scheduleLines, type ScheduleInput } from './schedule.ts'
import { KEEPALIVE_MAX_PINGS, cacheTtlMinutes, defaultCacheTtl, keepaliveIntervalMs } from './keepalive.ts'
import { EMPTY_CAPABILITIES_SIGNATURE, IDLE_MIN_TOKENS, openingText, reasonAfterTurn, reasonBeforeDelivery, rolloverBlocked, handoffTokens, type Segment } from './segments.ts'
import { parseInboxRecord } from './storage.ts'
import type { DotStore } from './store.ts'
import { factoryResetArchiveIds, factoryResetCounts, factoryResetStopGap, factoryResetTokenError, issueFactoryResetToken, type FactoryResetStopEvidence } from './factory-reset.ts'
import { formatWorkspaceFiles, listWorkspaceFiles as listWorkspaceTree, readWorkspaceText, WORKSPACE_LIST_MAX } from './workspace-inspect.ts'
import { eventTier } from './tiers.ts'
import { ArenaQueryError } from './arena-models.ts'
import { TaskModelError, formatTaskModels, pickTaskModel, type TaskModelCatalog, type TaskModelQuery } from './task-models.ts'
import { TaskPresetError, pickTaskPreset, usablePresets, type TaskPresetCatalog, type TaskPresetChoice } from './task-presets.ts'
import { inboundMessageCount, stamp, transcriptRows, type TranscriptRow } from './transcript.ts'
import { formatDuration, formatTokens } from './ui-copy.ts'
import type { RawEvent } from './chat.ts'
import { coreSettingsSnapshot, sameCoreSettings, type DotCoreSettingsSnapshot } from './core-settings.ts'
import { isSelfAppliedSetting, settingsUpdateBlock, SelfSettings } from './self-settings.ts'
import { approvalCardCopy, copyLocale, t, type CopyLocale } from './i18n/index.ts'
import { HOST_SCHEDULE_MUTATORS, hostScheduleTargetsDot, isTaskOnlySelector, TASK_ONLY_TOOLS, type CapabilityPluginManager, type DotCapabilities } from './capabilities.ts'
import type { CapabilityCatalogView, CapabilityGrant, CapabilityGroupView, DotMcpListView, DotMcpServerView, DotSettings } from './contracts.ts'
import { dotOwnedCredentialRefs, mcpCredentialRefs } from './contracts.ts'
import { MCP_CATALOG } from './mcp-catalog.ts'
import { sharedDotMcp } from './mcp-shared.ts'
import type { GateVerdict } from './tool-scope.ts'
import { RunLifecycleTracker, type FakeRunningCandidate } from './run-lifecycle.ts'
import type { WorkRunRetryStatus } from './contracts.ts'
import type { WorkBoardItem } from './work-board.ts'
import {
  BACKGROUND_LIMIT_MS,
  getAgentsService,
  hasJobsService,
  killJobs,
  activeSubagentTree,
  runningJobs,
  untilQuiet,
  type BackgroundAgentLike,
  type KilledJobSummary,
  type ServiceGetter,
} from './background.ts'
import {
  GithubPollCursorStore,
  deliveryHandoff,
  GithubPollSourceAdapter,
  GithubPoller,
  observePullClosure,
  redactGithubTokens,
  type ExecFileRunner,
} from './github-poll/index.ts'
import { githubJson, verifyTaskMerge } from './github-poll/task-merge.ts'
import { effectiveGithubPollSettings, normalizeGithubRepo } from './settings.ts'
import type { GithubPollStatusView, GithubPollTestResult } from './contracts.ts'

interface DotServiceOptions {
  readonly host: DotHost
  /** Optional host service getter for duck-typed access to optional `jobs`, `subagents`, `agents`. */
  readonly get?: ServiceGetter
  /** Optional override for the 30-minute background quiet-wait cap (defaults to BACKGROUND_LIMIT_MS). */
  readonly backgroundLimitMs?: number
  /** Ledger and the human's settings: rules are read live from it. */
  readonly store: DotStore
  /** Working directory of dot's own session. */
  readonly homeDir: string
  /** Preferred UI locale when known at construction time. */
  readonly locale?: CopyLocale
  /** Let original-session answerers settle approvals before waking dot. */
  readonly approvalGraceMs?: number
  /** How many cognition entries reach dot's prompt; pinned entries always do on top. */
  readonly cognitionPromptEntries?: number
  readonly timer?: Timer
  readonly now?: () => number
  readonly log?: (message: string) => void
  /** Existing plugin logger. Absent in tests; a write failure never changes the decision. */
  readonly trace?: Parameters<typeof emitDotTrace>[0]
  /** Durable peer-delivery rows. Absent only in tests that never send one. */
  readonly peers?: PeerLedger
  /** Optional extra-capability layer; absent in tests that never grant one. */
  readonly capabilities?: DotCapabilities
  /** Durable inbox rows. Absent only in tests that never submit one. */
  readonly inbox?: InboxLedger
  /** The host's plugin-manager service, looked up lazily; absent in tests and hosts without it. */
  readonly pluginManager?: () => unknown
  /** Host credential store: describes and releases dot-local MCP tokens by ref name; never returns values. */
  readonly credentials?: {
    describe?(ref: string): Promise<{ readonly configured: boolean; readonly masked?: string } | undefined>
    unset?(ref: string): Promise<unknown>
  }
  /** Global MCP server names on the host (manager rows + root tool names); the MCP page marks clashes. */
  readonly globalMcpNames?: () => Iterable<string>
  /** Git runner for task-worktree isolation; tests inject a fake. */
  readonly git?: GitRunner
  /** dot's own install, detected from the running module; write work inside it is guarded. */
  readonly selfInstall?: SelfInstall
  /** Rebuild run after a merged self-upgrade lands in the linked checkout; tests inject a fake. */
  readonly selfBuild?: (root: string, signal?: AbortSignal) => Promise<{ readonly ok: boolean; readonly output: string }>
  /** Optional `gh` CLI exec runner override (used in mock-gh tests). */
  readonly ghExec?: ExecFileRunner
  /** Optional timer override for GitHub polling scheduler. */
  readonly githubPollTimer?: Timer
}

/** The history tools themselves: their calls and results are not part of the record they read. */
const LOOKUP_TOOLS: ReadonlySet<string> = new Set([TOOL.searchHistory, TOOL.readHistory])

/** Writer/rework dispatches on one input revision stop after this many failed rounds. */
const FAILED_ROUND_LIMIT = 3

/** Sidebar title of dot's own workspace; the host keeps one title per workspace, so it is not translated. */
export const HOME_TITLE = 'Dorothy'
/** The middle of the recommended 8–12 second window; profile config may override it. */
export const APPROVAL_GRACE_MS = 10_000
/** At most this many distinct inbox records ride one delivered batch; the rest stay pending for the next flush. */
const INBOX_NOTICES_PER_DELIVERY = 20

/** npm package name (scope optional); install proposals accept no paths, urls, or git specs. */
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,213}$/i
/** Install proposals pin an exact published version, never a range or tag. */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

export class DotError extends HarnessError {
  constructor(code: string, message: string) { super(message, code) }
}

type RelayOutcome =
  | { readonly decided: 'pending'; readonly id: string; readonly settled: Promise<PendingAnswer | undefined>; readonly withdraw: () => void }
  | { readonly decided: 'deny' }
  | { readonly decided: 'skip' }

const GITHUB_ACTOR_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/

const GITHUB_STATE_CHANGE_TYPES = new Set(['pull_request.closed', 'pull_request.merged', 'pull_request.reopened', 'issues.closed', 'issues.reopened'])

function githubSenderLine(record: InboxRecord): string {
  const actor = record.actor ?? ''
  if (!actor && GITHUB_STATE_CHANGE_TYPES.has(record.type)) return 'From: unknown actor'
  if (!GITHUB_ACTOR_RE.test(actor)) return 'From: unverified sender'
  const bot = actor.endsWith('[bot]') ? ' (bot account)' : ''
  const role = record.actorRole
  if (!role || !GITHUB_AUTHOR_ASSOCIATIONS.includes(role)) return `From: ${actor} · GitHub association unknown${bot}`
  return `From: ${actor} · GitHub association ${role}${bot}`
}

function realpathIfResolvable(path: string): string | undefined {
  try { return realpathSync(path) } catch { return undefined }
}

function pathSpellings(path: string): readonly string[] {
  const resolved = resolve(expandHome(path))
  const real = realpathIfResolvable(resolved)
  return real && real !== resolved ? [resolved, real] : [resolved]
}

function sameOrAncestorPath(root: string, target: string): boolean {
  return pathSpellings(root).some(rootPath => pathSpellings(target).some(targetPath => insideOrEqual(rootPath, targetPath)))
}

/** Registered work locations must not widen Dorothy's boundary to a whole home or drive. */
function widenedReadRoot(root: string): boolean {
  const spellings = pathSpellings(root)
  if (spellings.some(path => parse(path).root === path)) return true
  const resolved = spellings[0]!
  return sameOrAncestorPath(resolved, homedir()) || sameOrAncestorPath(resolved, dshHomeDir())
}

interface PendingSettingsUpdate {
  readonly snapshot: DotCoreSettingsSnapshot
  readonly block: string
  readonly sessionId?: string
}

export class DotService {
  readonly pending: PendingHub
  readonly selfSettings: SelfSettings
  private readonly batcher: NoticeBatcher
  private readonly noticeReads = new NoticeReadLedger()
  private readonly noticeReadScans = new Set<string>()
  private readonly idleChecker: IdleChecker
  private readonly reminders: ReminderClock
  private readonly inbox: InboxLedger
  private ensuring: Promise<string> | undefined
  private ensureDotFailure?: { readonly at: number; readonly error: unknown }
  private homeRegistered = false
  private lane: Promise<unknown> = Promise.resolve()
  private closing = false
  private disposal?: Promise<void>
  private readonly inFlight = new Set<Promise<unknown>>()
  /** One host-list reconciliation at a time; overlapping board polls share it. */
  private watchedSync?: Promise<void>
  private readonly now: () => number
  private idleSince?: number
  private fakeRunningTimer: unknown
  private fakeRunningTimerAt?: number
  private lastFakeCheckAt?: number
  private readonly fakeRunningReports = new Map<string, number>()
  /** Changes to the agreements and cognition run one at a time, so two never start from the same text. */
  private knowledgeLane: Promise<unknown> = Promise.resolve()
  private requestedSegment?: { focus?: string }
  private rolloverBlockedWarnedSession?: string
  private contextFullStalled?: string
  /** Core values this process started with, used only until a delivered update establishes the acknowledged baseline. */
  private readonly startupCoreSettings: DotCoreSettingsSnapshot
  private acknowledgedCoreSettings?: DotCoreSettingsSnapshot
  private pendingSettingsUpdate?: PendingSettingsUpdate
  private readonly retryingCardNotifications = new Set<string>()
  /** Install approvals currently downloading outside the serial lane. */
  private readonly installingProposals = new Set<string>()
  /** Open capability asks, so a settings change that revokes the grant settles them before the human answers. */
  private readonly openCapabilityAsks = new Map<string, { readonly chain: readonly string[]; readonly withdraw: () => void }>()
  /** Uploaded files not yet consumed by a sent chat message; insertion order is age order. */
  private readonly fileReceipts = new Map<string, { readonly ref: ChatFileRef; readonly at: number }>()
  /** Truncated approvals dot read in full; allowing one without a read is refused. */
  private readonly readApprovals = new Set<string>()
  private readonly childRefreshers = new Set<() => void>()
  private readonly childReleases = new Map<string, () => void>()
  private resetArmed?: { readonly token: string; readonly expiresAt: number }
  /** Bumped by every factory reset so a report captured across it skips link writes. */
  private resetGeneration = 0
  /** Set while factory reset owns the lifecycle; independent background work refuses to start. */
  private resetting = false
  private currentLocale: CopyLocale | undefined
  private readonly updates: AutoUpdater
  private readonly timer: Timer
  /** The armed cache-keepalive of the current idle stretch; lastAt is the last turn end or ping. */
  private keepalive?: { readonly sessionId: string; pings: number; lastAt: number; handle?: unknown }
  /** The last successful cache ping, scoped to the dot session it warmed. */
  private lastKeepaliveAt?: { readonly sessionId: string; readonly at: number }
  readonly cards: DotCards
  /** The single background reflection pass; the reminder clock ticks its gate. */
  readonly reflection: ReflectionRunner
  /**
   * The upgrade marker that was already on disk when this process started.
   * Only that marker may be hashed, announced, and cleared; a marker this
   * instance writes in deploySelfBuild stays until a new process starts.
   */
  private readonly startupSelfUpgrade: SelfUpgradeMarker | undefined
  readonly lifecycle: RunLifecycleTracker
  /** Provenance of the turn dot is in, frozen at delivery time and never mutated in place. */
  private turnOrigin: Readonly<{ sessionId: string; origin: RunOrigin | undefined }> | undefined
  private readonly emittedClosures = new Set<string>()
  /** Snapshots saved but not yet referenced by a committed run or verification; snapshot GC keeps them. */
  private readonly pendingArtifacts = new Set<string>()
  readonly githubPollCursorStore: GithubPollCursorStore
  private readonly githubPollAdapter: GithubPollSourceAdapter
  private readonly githubPoller: GithubPoller
  private readonly taskMerges = new Map<string, TaskMerge & { branch: string; lineLimit: number }>()
  private settlingTimer?: ReturnType<typeof setInterval>
  private readonly settlingRetries = new Map<string, { attempts: number; nextAt: number }>()
  private settlingTickRunning = false

  private get getService(): ServiceGetter | undefined { return this.options.get }

  /** Read/test facade; ownership and mutation live in the lifecycle tracker. */
  get retryHealth() {
    return {
      get: (sessionId: string) => this.lifecycle.retryStatus(sessionId),
      list: () => this.lifecycle.listRetryStatus(),
      accumulatedWaitMs: (sessionId: string, now?: number) => this.lifecycle.retryAccumulatedWaitMs(sessionId, now),
    }
  }

  constructor(private readonly options: DotServiceOptions) {
    this.currentLocale = options.locale ?? options.store.uiLocale
    this.startupCoreSettings = coreSettingsSnapshot(options.store.settings)
    this.acknowledgedCoreSettings = options.store.coreSettingsAcknowledged ?? this.startupCoreSettings
    if (options.store.coreSettingsAcknowledged !== undefined && !sameCoreSettings(this.startupCoreSettings, this.acknowledgedCoreSettings)) {
      this.pendingSettingsUpdate = { snapshot: this.startupCoreSettings, block: settingsUpdateBlock(options.store.settings) }
    }
    this.inbox = options.inbox ?? new InboxLedger(memoryInboxTable(), parseInboxRecord)
    this.cards = new DotCards(options.store, options.log, () => this.now())
    this.now = options.now ?? Date.now
    this.timer = options.timer ?? realTimer
    this.lifecycle = new RunLifecycleTracker({
      getService: options.get,
      isClosing: () => this.closing,
      shouldHandleJobOwner: owner => {
        const run = this.store.work.sessionRun(owner)
        return run !== undefined && !runIsTerminal(run)
      },
      onJobsActivity: () => this.armIdleCheck(),
      activeRuns: () => this.store.work.occupying().flatMap(run => {
        const sessionId = run.sessionId ?? run.requestedSessionId
        return run.phase === 'active' && sessionId ? [{ runId: run.id, changeId: run.changeId, sessionId, startedAt: run.createdAt }] : []
      }),
      isSessionRunning: sessionId => this.host.isRunning(sessionId),
      pendingWaitIntervals: (sessionId, now) => this.pending.waitIntervals(sessionId, now),
      hasOpenPending: sessionId => this.pending.forSession(sessionId).length > 0,
      now: () => this.now(),
    })
    this.pending = new PendingHub(this.now)
    this.pending.onChange(() => { void this.pruneApprovalDetails() })
    this.selfSettings = new SelfSettings(this)
    this.reflection = new ReflectionRunner({
      host: options.host,
      store: options.store,
      homeDir: options.homeDir,
      now: this.now,
      applyCognition: (ops, baseVersion) => this.applyCognitionOps(ops, baseVersion),
      cognitionPromptEntries: () => this.cognitionPromptEntries,
      isDotIdle: () => {
        const dot = this.store.dotSessionId
        return dot !== undefined && !this.options.host.isRunning(dot)
      },
      recipeHints: () => this.reflectionRecipeHints(),
      sessions: () => this.reflectionSessions(options.store.lastReflectedAt),
      ...options.log ? { log: options.log } : {},
    })
    this.pending.onChange(() => {
      this.batcher.dropWhere(item => item.requestId !== undefined && this.pending.get(item.requestId) === undefined)
      this.armIdleCheck()
      void this.store.syncPending(this.pending.list())
    })
    this.lifecycle.onRetryChange(() => {
      this.armIdleCheck()
    })
    this.store.work.onProgress((runId) => {
      const run = this.store.work.run(runId)
      const sessionId = run?.sessionId ?? run?.requestedSessionId
      if (sessionId) this.lifecycle.noteRunProgress(sessionId, this.now())
      this.armIdleCheck()
    })
    this.lifecycle.ensureBackgroundJobsSubscription()
    this.idleChecker = new IdleChecker(
      mode => {
        if (!this.canIdleCheck()) return []
        const ordinary = mode === 'all'
          ? idleCandidates(this.store.list(), this.pending.list(), this.store.workIdle(), this.retryingSessionIds(), this.backgroundBusySessionIds())
          : []
        const fake = this.lifecycle.fakeRunningCandidates(this.now())
        const combine = (found: readonly FakeRunningCandidate[]) => {
          this.pruneFakeRunningReports()
          const unreported = found.filter(candidate => this.fakeRunningReports.get(candidate.runId) !== candidate.lastActivityAt)
          const combined = [...ordinary, ...unreported.map(candidate => {
            const change = this.store.work.change(candidate.changeId)
            const waited = candidate.deductedWaitMinutes
            const tool = candidate.hasTimedOutOpenToolCall ? ' A foreground tool call has been open for over 1 hour.' : ''
            return {
              id: candidate.changeId,
              title: change?.title ?? candidate.changeId,
              status: 'active',
              reason: `run ${candidate.runId} is still marked running but has had no events, tool activity, or delivery progress for ${candidate.silentMinutes} minutes (${waited} minutes of legitimate retry, approval, question, or quiet waiting deducted).${tool} Use dot_task to inspect or stop this run with action=cancel, task_id and run_id. Once stopped, dispatch the same task and input revision again if still needed, then tell the human.`,
              dedupeKey: `fake-running:${candidate.runId}:${candidate.lastActivityAt}`,
              ephemeral: true,
              fakeRunning: { runId: candidate.runId, lastActivityAt: candidate.lastActivityAt },
            }
          })]
          this.armFakeRunningTimer()
          return combined
        }
        return typeof (fake as Promise<readonly FakeRunningCandidate[]>).then === 'function'
          ? (fake as Promise<readonly FakeRunningCandidate[]>).then(combine)
          : combine(fake as readonly FakeRunningCandidate[])
      },
      candidates => {
        for (const row of candidates) {
          const fake = row.fakeRunning
          if (fake) this.fakeRunningReports.set(fake.runId, fake.lastActivityAt)
        }
        this.armFakeRunningTimer()
        this.emit({ event: DOT_TRACE.idleFired, message: 'Routine check fired.', data: { candidates: candidates.map(row => `${row.id}:${row.reason}`).join('; ') } })
        this.notify({ sessionId: this.store.dotSessionId!, kind: 'idle-check', text: `Routine check: ${candidates.map(row => `${row.id} "${row.title}": ${row.reason}`).join('; ')}\n  ${IDLE_SILENCE_HINT}`, at: this.now() })
      },
      options.timer,
      () => this.emit({ event: DOT_TRACE.idleSuppressed, message: 'Routine check did not fire.', data: { reason: 'unchanged' } }),
    )
    this.batcher = new NoticeBatcher(items => this.deliver(items), {
      isIdle: () => !!this.store.dotSessionId && !this.host.isRunning(this.store.dotSessionId),
      onEnqueue: () => this.idleChecker.cancel(),
      onEmpty: () => this.armIdleCheck(),
      ...options.timer ? { timer: options.timer } : {},
    })
    this.reminders = new ReminderClock({
      store: options.store,
      now: this.now,
      deliver: text => this.remind(text),
      runRecipe: record => this.recipeReminderRun(record),
      // The reflection check and a usage pass ride the reminder clock's
      // periodic wake-up; usage goes straight in (not revision-gated) so a
      // drained backlog still resumes on the next tick.
      onPeriodic: () => {
        if (this.resetting) return
        void this.captureRunUsage()
        void this.reflection.tick().catch(() => undefined)
      },
      ...options.timer ? { timer: options.timer } : {},
      ...options.log ? { log: options.log } : {},
    })
    this.updates = new AutoUpdater({
      manager: () => options.pluginManager?.() as PluginManagerLike | undefined,
      store: options.store,
      settings: () => options.store.settings,
      isQuiet: () => {
        const dot = this.store.dotSessionId
        const workBusy = this.store.work.occupying().some(run => {
          if (run.phase === 'active') return true
          if (run.phase !== 'reserved' && run.phase !== 'settling') return false
          const sessionId = run.sessionId ?? run.requestedSessionId
          return sessionId !== undefined && this.host.isRunning(sessionId)
        })
        return !this.closing
          && !this.resetting
          && (dot === undefined || !this.host.isRunning(dot))
          && this.batcher.pendingNonQuiet === 0
          && this.pending.list().length === 0
          && !workBusy
          && this.lifecycle.activeQuietWaitSessionIds().length === 0
          && !this.reflection.running
          && this.installingProposals.size === 0
          && this.selfDeployPending === 0
      },
      now: this.now,
      timer: options.timer ?? realTimer,
      ...options.log ? { log: options.log } : {},
      emit: input => this.emit(input),
    })
    this.startupSelfUpgrade = options.store.selfUpgrade
    this.githubPollCursorStore = new GithubPollCursorStore(options.store.githubPollTable())
    this.githubPollAdapter = new GithubPollSourceAdapter({
      settings: () => effectiveGithubPollSettings(this.store.settings),
      cursorStore: this.githubPollCursorStore,
      homeDir: options.homeDir,
      links: () => this.store.links,
      putLink: link => this.store.putLink(link),
      change: id => this.store.work.change(id),
      runsForChange: changeId => this.store.work.listRuns().filter(run => run.changeId === changeId),
      markClosureReady: (changeId, detail) => this.store.work.markClosureReady(changeId, detail),
      emitResultNotice: (change, detail) => this.emitClosureResultNotice(change, detail),
      inboxList: () => this.inbox.list(),
      submitInbox: event => this.submitInbox(event),
      dotSessionId: () => this.store.dotSessionId,
      trace: (event, message, data) => this.emit({ event, message, ...(data ? { data } : {}) }),
      now: this.now,
    })
    this.githubPoller = new GithubPoller({
      settings: () => effectiveGithubPollSettings(this.store.settings),
      cursorStore: this.githubPollCursorStore,
      adapter: this.githubPollAdapter,
      links: () => this.store.links,
      putLink: link => this.store.putLink(link),
      changes: () => new Map(this.store.work.listChanges().map(c => [c.id, c])),
      runs: () => this.store.work.listRuns(),
      onCycleEvents: () => { this.batcher.wake() },
      trace: (event, message, data) => this.emit({ event, message, ...(data ? { data } : {}) }),
      log: options.log,
      timer: options.githubPollTimer ?? options.timer,
      now: this.now,
      ...(options.ghExec ? { exec: options.ghExec } : {}),
    })
  }

  get store(): DotStore { return this.options.store }
  get host(): DotHost { return this.options.host }
  get homeDir(): string { return this.options.homeDir }
  get rules(): RuleConfig { return this.store.settings }
  get dotSessionId(): string | undefined { return this.store.dotSessionId }
  get locale(): CopyLocale { return this.currentLocale ?? this.store.uiLocale ?? 'zh' }

  /** Live roots Dorothy may read; recomputed so workspace, task, and Office changes apply immediately. */
  readRoots(): readonly string[] {
    const roots: string[] = []
    const seen = new Set<string>()
    const add = (root: string | undefined) => {
      if (!root || !root.trim() || seen.has(root)) return
      seen.add(root)
      roots.push(root)
    }
    const addRegistered = (root: string | undefined) => {
      if (root && !widenedReadRoot(root)) add(root)
    }
    for (const row of this.host.listWorkspaces()) addRegistered(row.path)
    for (const change of this.store.work.listChanges()) addRegistered(change.cwd)
    for (const run of this.store.work.listRuns()) addRegistered(run.workspaceRoot)
    add(this.homeDir)
    const dshHome = dshHomeDir()
    let attachmentRoot: string | undefined
    try {
      const attachments = this.getService?.('attachments') as { readonly root?: unknown } | undefined
      if (typeof attachments?.root === 'string' && attachments.root.trim()) attachmentRoot = join(attachments.root, 'files')
    } catch { /* optional service probe */ }
    add(attachmentRoot ?? join(dshHome, 'attachments', 'v1', 'files'))
    let officeOutput: string | undefined
    try {
      const officeKit = this.getService?.('officeKit') as { readonly outputDirectory?: unknown } | undefined
      if (typeof officeKit?.outputDirectory === 'string' && officeKit.outputDirectory.trim()) officeOutput = officeKit.outputDirectory
    } catch { /* optional service probe */ }
    add(officeOutput ?? join(dshHome, 'office-kit', 'outputs'))
    return roots
  }

  private mcpServerNames(): string[] {
    return [...new Set([...(this.options.globalMcpNames?.() ?? []), ...Object.keys(this.store.settings.mcpServers ?? {})])]
  }

  async syncLocale(raw: string | undefined): Promise<CopyLocale> {
    if (!raw?.trim()) return this.locale
    const next = copyLocale(raw, 'en')
    const before = this.locale
    this.currentLocale = next
    await this.store.setUiLocale(next)
    if (before !== next && !this.closing) {
      const dot = this.store.dotSessionId
      const segment = this.store.segment
      if (dot && segment && segment.sessionId === dot && !this.host.isRunning(dot)) {
        await this.serial(() => this.refreezeIfUnreplied(dot)).catch(() => undefined)
      }
    }
    return next
  }

  isDot(sessionId: string | undefined): boolean {
    return sessionId !== undefined && sessionId === this.store.dotSessionId
  }

  /** Whether a session belongs to Dorothy's live segment or a dot-dispatched run. */
  isManagedSession(sessionId: string | undefined): boolean {
    if (!sessionId) return false
    return this.isDot(sessionId) || this.store.ownsSession(sessionId) || this.store.work.sessionRun(sessionId) !== undefined
  }

  onRetryChange(listener: () => void): () => void {
    return this.lifecycle.onRetryChange(listener)
  }

  hasActiveQuietWait(sessionId: string): boolean {
    return this.lifecycle.hasQuietWait(sessionId)
  }

  quietWaitMs(sessionId: string, now = this.now()): number {
    return this.lifecycle.quietWaitMs(sessionId, now)
  }

  onBackgroundJobsChange(listener: () => void): () => void {
    return this.lifecycle.onBackgroundJobsChange(listener)
  }

  private ensureBackgroundJobsSubscription(): void {
    this.lifecycle.ensureBackgroundJobsSubscription()
  }

  private abortQuietWait(sessionId: string | undefined, reason: string, clearAbandoned = true): void {
    if (!sessionId) return
    if (this.lifecycle.abortQuietWait(sessionId, this.now(), reason, clearAbandoned)) {
      this.armIdleCheck()
    }
  }

  private backgroundBusySessionIds(): ReadonlySet<string> {
    const busy = new Set<string>(this.lifecycle.activeQuietWaitSessionIds())
    for (const item of this.store.workIdle()) {
      for (const sessionId of item.sessionIds) {
        if (!busy.has(sessionId) && runningJobs(this.getService, sessionId).length > 0) busy.add(sessionId)
      }
    }
    for (const run of this.store.work.occupying()) {
      const sessionId = run.sessionId ?? run.requestedSessionId
      if (sessionId && !busy.has(sessionId) && runningJobs(this.getService, sessionId).length > 0) busy.add(sessionId)
    }
    return busy
  }

  onSessionEvent(sessionId: string, event: RawEvent): void {
    if (this.closing || !sessionId || !this.isManagedSession(sessionId)) return
    if (event.type === 'user/message') {
      const sourceKind = (event.data as { source?: { kind?: unknown } } | undefined)?.source?.kind
      if (sourceKind !== 'tool-jobs') this.lifecycle.clearQuietWaitAbandoned(sessionId)
    }
    this.lifecycle.observeSessionEvent(sessionId, event)
    this.armIdleCheck()
  }

  onAgentCreated(sessionId: string, status: 'idle' | 'running', events: readonly RawEvent[]): void {
    if (this.closing || !sessionId || !this.isManagedSession(sessionId)) return
    this.lifecycle.restoreSession(sessionId, status, events)
  }

  backfillManagedRetryHealth(): void {
    if (this.closing) return
    let live: ReturnType<NonNullable<DotHost['listLiveAgents']>>
    try {
      live = this.host.listLiveAgents?.() ?? []
    } catch {
      return
    }
    for (const agent of live) {
      if (!agent?.sessionId || !this.isManagedSession(agent.sessionId)) continue
      this.lifecycle.restoreSession(agent.sessionId, agent.status, agent.events)
    }
  }

  noteAgentDisposed(sessionId: string): void {
    this.lifecycle.removeSession(sessionId, this.now())
    this.armIdleCheck()
  }

  private retryingSessionIds(): ReadonlySet<string> {
    return this.lifecycle.retryingSessionIds()
  }

  private withRetryStatus(item: WorkBoardItem): WorkBoardItem {
    this.ensureBackgroundJobsSubscription()
    const jobsAvailable = hasJobsService(this.getService)
    let changed = false
    const runs = item.runs.map(run => {
      const status = run.sessionId ? this.lifecycle.retryStatus(run.sessionId) : undefined
      const liveRun = run.phase !== 'completed' && run.phase !== 'failed' && run.phase !== 'stopped'
      const backgroundJobCount = jobsAvailable && liveRun && run.sessionId
        ? runningJobs(this.getService, run.sessionId).length
        : 0
      if (!status && backgroundJobCount === 0) return run
      changed = true
      const retryStatus: WorkRunRetryStatus | undefined = status
        ? {
            kind: status.kind,
            attempts: status.attempts,
            since: status.since,
            accumulatedMs: status.accumulatedMs,
          }
        : undefined
      return {
        ...run,
        ...(retryStatus !== undefined ? { retryStatus } : {}),
        ...(backgroundJobCount > 0 ? { backgroundJobCount } : {}),
      }
    })
    return changed ? { ...item, runs } : item
  }

  /** Deny child-session tools on one agent, enforce run write-scopes, and register dot_peer. A repeat is a no-op. */
  sealAgent(agent: unknown): void {
    const id = (agent as { session?: { id?: unknown } } | null)?.session?.id
    const guard = typeof id === 'string'
      ? (exec: Parameters<typeof guardRunWriteTool>[1]) => {
          const run = this.store.work.sessionRun(id)
          return run ? guardRunWriteTool(run, exec, process.platform, this.mcpServerNames()) : { allow: true as const }
        }
      : undefined
    const sealed = sealChildSession(agent, input => this.peerSend(input), this.childRefreshers, guard)
    if (sealed.applied && typeof id === 'string') {
      this.childReleases.set(id, sealed.release)
      this.emit({ event: DOT_TRACE.childSealed, message: `Sealed child-session tools on ${id}.`, sessionId: id })
    }
  }

  refreshChildSeals(): void { refreshChildSeals(this.childRefreshers) }

  /** Drop one sealed agent so a closed session does not keep its context alive. */
  releaseChildSeal(sessionId: string): void {
    const release = this.childReleases.get(sessionId)
    if (!release) return
    this.childReleases.delete(sessionId)
    release()
  }

  releaseChildSeals(): void {
    const releases = [...this.childReleases.values()]
    this.childReleases.clear()
    this.childRefreshers.clear()
    for (const release of releases) release()
  }

  /** Seal only a session this ledger already records as one dot opened. */
  sealIfOwned(agent: unknown): void {
    const id = (agent as { session?: { id?: unknown } } | null)?.session?.id
    if (typeof id !== 'string' || this.isDot(id) || !this.store.ownsSession(id)) return
    this.sealAgent(agent)
  }

  /** Best-effort seal for sessions that were already open when the plugin started. */
  async sealExisting(): Promise<void> {
    // Approval requests live only in memory; a restart leaves their cards
    // unanswerable, so unanswered approval-bound cards expire now.
    for (const card of this.store.cards) {
      if (card.approvalId !== undefined && !card.answer && !card.expired) {
        await this.store.expireCard(card.id).catch(error => this.options.log?.(`dsh-dot: stale card expiry was not saved: ${messageOf(error)}`))
      }
    }
    const prepare = this.host.prepareOwnedSession
    const sealIfLive = this.host.sealIfLive
    const active = new Set<string>()
    for (const run of this.store.work.listRuns()) {
      if (runIsTerminal(run) || run.creation !== 'confirmed' || !run.sessionId) continue
      active.add(run.sessionId)
    }
    for (const task of this.store.list()) if (task.status === 'running') active.add(task.sessionId)
    for (const sessionId of this.store.ownedSessionIds()) {
      if (active.has(sessionId) && prepare) {
        try { await prepare.call(this.host, sessionId) } catch { /* the next status event seals a live agent */ }
      } else if (sealIfLive) {
        try { sealIfLive.call(this.host, sessionId) } catch { /* the next status event seals a live agent */ }
      }
    }
  }

  peerSend(input: PeerSendInput): Promise<string> {
    const ledger = this.options.peers
    if (!ledger) return Promise.resolve('Error [dot/peer-unavailable]: peer delivery is not available; nothing was sent.')
    return ledger.run(() => deliverPeer(input, {
      now: () => this.now(),
      owns: id => this.store.ownsSession(id),
      isDorothy: id => this.store.dotSessionId === id,
      bounce: async ({ senderSessionId, deliveryId, text }) => {
        const run = this.store.work.sessionRun(senderSessionId)
        const subject = run ? `task:${run.changeId}` : `session:${senderSessionId}`
        const title = run ? `Worker ${run.id} bounced out-of-scope follow-up` : 'Worker bounced out-of-scope follow-up'
        const result = await this.submitInbox({
          source: 'dot-peer',
          sourceId: senderSessionId,
          deliveryId,
          type: 'peer.bounce',
          subject,
          title,
          actor: senderSessionId,
          summary: redactGithubTokens(text).replace(/\s+/g, ' ').trim().slice(0, 500),
          receivedAt: this.now(),
        })
        this.emit({
          event: DOT_TRACE.githubPollBounced,
          message: `Worker ${senderSessionId} bounced follow-up ${deliveryId} to inbox.`,
          sessionId: senderSessionId,
          ...(run ? { changeId: run.changeId } : {}),
          data: { deliveryId, result },
        })
        return result
      },
      get: id => ledger.read(id),
      put: row => ledger.write(row),
      prove: async (target, sender, deliveryId, text) => {
        try { return countRelayInserts(await this.host.readEvents(target), deliveryId, sender, text) } catch { return undefined }
      },
      relay: async (target, sender, text, deliveryId) => {
        this.abortQuietWait(target, 'peer', true)
        this.store.work.claimLiveRelay(deliveryId)
        try {
          await this.host.relay(target, sender, text, deliveryId, () => this.peerTarget(target).ok)
        } finally {
          this.store.work.releaseLiveRelay(deliveryId)
        }
      },
      hold: (target, sender, deliveryId, text) => this.store.work.holdPeer(target, sender, deliveryId, text, this.now()),
      release: (target, deliveryId, status) => this.store.work.settlePeer(target, deliveryId, status, this.now()),
      admit: target => this.peerTarget(target),
      trace: (event, message, data) => this.emit({
        event,
        message,
        ...(typeof data.senderSessionId === 'string' ? { sessionId: data.senderSessionId } : {}),
        data,
      }),
    }))
  }

  /** Same delivery gate as a supplement: the target run is active and still holds its current input. */
  private peerTarget(sessionId: string): { readonly ok: true } | { readonly ok: false; readonly message: string } {
    const run = this.store.work.sessionRun(sessionId)
    if (!run) return { ok: false, message: `${sessionId} has no run; nothing was sent. Read the board instead of messaging a finished session.` }
    if (run.phase !== 'active') return { ok: false, message: `${run.id} is ${run.phase}; nothing was sent. Read the board instead of messaging a finished session.` }
    const allowed = this.store.work.dispatchAllowed(run.id)
    if (!allowed.ok) return { ok: false, message: `${allowed.message}; nothing was sent.` }
    return { ok: true }
  }

  /**
   * Return dot's live session, resuming it after a restart and creating it on
   * first use. A stored session that cannot be reopened is followed by a new
   * segment that carries over what its log still gives. dot's sessions carry
   * the subagent origin, so the sidebar never lists them; the plugin's own
   * panel is their only chat.
   */
  ensureDot(): Promise<string> {
    if (this.closing) return Promise.reject(new DotError('dot/disposed', 'dot is shutting down'))
    const failed = this.ensureDotFailure
    if (failed && this.now() - failed.at < 30_000) return Promise.reject(failed.error)
    if (!this.ensuring) {
      const attempt = (async () => {
        // Registered once per run, so the workspace is in the sidebar from dot's first use on.
        if (!this.homeRegistered) {
          await this.homeWorkspace().then(() => { this.homeRegistered = true }, error => { this.options.log?.(`dsh-dot: dot's own workspace was not registered: ${messageOf(error)}`) })
        }
        const existing = this.store.dotSessionId
        if (existing === undefined) {
          await mkdir(this.options.homeDir, { recursive: true })
          const sessionId = await this.host.createDot(this.options.homeDir, PRESET_ID)
          await this.store.beginSegment({ sessionId, startedAt: this.now(), ...await this.frozen(sessionId) })
          return this.openedDot(sessionId)
        }
        if (await this.host.resumeDot(existing, PRESET_ID)) {
          // A session from before segments existed gets its record on first use.
          if (!this.store.segment) await this.store.beginSegment({ sessionId: existing, startedAt: this.now(), ...await this.frozen(existing) })
          return this.openedDot(existing)
        }
        await mkdir(this.options.homeDir, { recursive: true })
        return this.openedDot(await this.rollover(existing, 'lost'))
      })()
      const tracked = attempt.then(
        sessionId => { this.ensureDotFailure = undefined; return sessionId },
        error => { this.ensureDotFailure = { at: this.now(), error }; throw error },
      ).finally(() => { if (this.ensuring === tracked) this.ensuring = undefined })
      this.ensuring = tracked
    }
    return this.ensuring
  }

  /** Upload one file ahead of its message and issue the short-lived receipt the composer sends back. */
  async attachFile(name: string, data: string): Promise<ChatFileReceipt> {
    const canonical = checkChatFileData(data)
    const clean = fileName(name) ?? 'file'
    this.pruneFileReceipts()
    const ref = checkChatFileRef(await this.host.attachFile(clean, canonical))
    const id = randomUUID()
    this.fileReceipts.set(id, { ref, at: this.now() })
    this.pruneFileReceipts()
    return { id, name: ref.name, bytes: ref.bytes }
  }

  private pruneFileReceipts(): void {
    const cutoff = this.now() - CHAT_FILE_RECEIPT_TTL_MS
    for (const [id, row] of this.fileReceipts) {
      if (row.at < cutoff) this.fileReceipts.delete(id)
    }
    while (this.fileReceipts.size > CHAT_FILE_RECEIPT_LIMIT) {
      const oldest = this.fileReceipts.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.fileReceipts.delete(oldest)
    }
  }

  private resolveFileReceipts(ids: readonly string[]): readonly ChatFileRef[] {
    this.pruneFileReceipts()
    const seen = new Set<string>()
    const refs: ChatFileRef[] = []
    for (const id of ids) {
      if (seen.has(id)) throw new DotError('dot/invalid', 'Duplicate attachment receipt id; nothing was sent.')
      seen.add(id)
      const row = this.fileReceipts.get(id)
      if (!row) throw new DotError('dot/file-expired', 'That attachment upload is no longer available. Attach the file again and resend; nothing was sent.')
      refs.push(row.ref)
    }
    return refs
  }

  /** The human's message from dot's chat panel. Images and files are admitted with the text. */
  async say(text: string, cardReply?: { card: DotCardRecord; answer: ViewAnswer }, images?: readonly ChatImage[], files?: readonly string[]): Promise<void> {
    const body = text.trim()
    const pictures = checkChatImages(images)
    const fileIds = checkChatFileIds(files)
    if (!body && pictures.length === 0 && fileIds.length === 0) throw new DotError('dot/invalid', 'message must be non-empty')
    await this.serial(async () => {
      const documents = this.resolveFileReceipts(fileIds)
      const dot = await this.ready()
      this.turnOrigin = Object.freeze({ sessionId: dot, origin: undefined })
      // The human already wakes dot, so carried updates join the same message
      // instead of becoming a separate model turn of their own.
      const notices = this.liveNotices(this.batcher.take())
      const card = cardReply && this.store.cards.find(row => row.id === cardReply.card.id)
      const message = cardReply ? cardAnswerText(card ?? cardReply.card, cardReply.answer, this.locale) : body
      // A pending agreement note from the reflection pass rides the same carried
      // prefix as batched updates; it reaches dot once and is cleared after delivery.
      const agreementNotes = this.store.agreementNotes.trim()
      const settingsUpdate = this.settingsUpdateForDelivery(dot)
      const carried = [
        settingsUpdate?.block ?? '',
        agreementNotes ? agreementNotesBlock(agreementNotes) : '',
        notices.length > 0 ? this.formatQueuedNotices(notices) : '',
      ].filter(Boolean).join('\n\n')
      const batch = notices.length ? this.makeNoticeBatch(dot, 'say', notices) : undefined
      if (batch) this.noticeReads.register(batch)
      try {
        await this.host.say(dot, message, carried || undefined, cardReply?.answer, pictures.length > 0 ? pictures : undefined, notices.length ? formatNoticeDisplay(notices) : undefined, documents, batch ? { id: batch.id, refs: batch.refs } : undefined)
      } catch (error) {
        if (batch) this.noticeReads.delete(batch.id)
        this.batcher.requeueCarried(this.liveNotices(notices))
        throw error
      }
      if (settingsUpdate) await this.acknowledgeSettingsUpdate(settingsUpdate)
      for (const id of fileIds) this.fileReceipts.delete(id)
      this.recoverInbox()
      // Delivery already succeeded: a bookkeeping failure must never requeue
      // carried notices or invite the human to send the same answer twice.
      if (agreementNotes) await this.store.clearAgreementNotes().catch(error => this.options.log?.(`dsh-dot: agreement note was not cleared: ${messageOf(error)}`))
      await this.store.expireCards(cardReply?.card.id).catch(error => this.options.log?.(`dsh-dot: card expiry was not saved: ${messageOf(error)}`))
      await this.store.noteConversation(this.now()).catch(error => this.options.log?.(`dsh-dot: conversation time was not saved: ${messageOf(error)}`))
    })
  }

  private openApprovalIds(): Set<string> {
    return new Set(this.pending.list().filter(row => row.kind === 'approval').map(row => row.id))
  }

  saveApprovalDetail(detail: import('./contracts.ts').ApprovalDetail): Promise<void> {
    if (this.closing) return Promise.reject(new DotError('dot/disposed', 'dot is shutting down'))
    // Update store.approvalDetails synchronously before async persistence so
    // dot_answer action=read never races with a newly arrived request.
    const run = this.store.saveApprovalDetail(detail, this.openApprovalIds())
    this.inFlight.add(run)
    void run.then(() => this.inFlight.delete(run), () => this.inFlight.delete(run))
    return run
  }

  readApprovalDetail(id: string): string {
    const detail = this.store.approvalDetails.find(row => row.requestId === id)
    if (detail) {
      this.readApprovals.add(id)
      return JSON.stringify(detail)
    }
    if (this.pending.get(id)?.kind === 'approval') {
      throw new DotError('dot/human-required', `full arguments for approval ${id} are unavailable; relay it to the human for a direct decision`)
    }
    throw new DotError('dot/unknown-request', `no recorded approval ${id}`)
  }

  /**
   * The pre-execute verdict for a tool outside dot's locked set. A granted
   * extra runs only while it is still granted and was applied when the current
   * segment started: the human's mid-segment change never edits a live
   * request's tool list, but revocation denies at once.
   */
  async capabilityGate(exec: { readonly name: string; readonly callId?: string; readonly arguments?: unknown; readonly signal?: AbortSignal }): Promise<GateVerdict> {
    const caps = this.options.capabilities
    const dot = this.store.dotSessionId
    if (!caps || !dot || this.closing) return { kind: 'deny', reason: 'This preset cannot run that tool.' }
    // Task-run tools never reach dot's own session; if one was somehow applied
    // anyway the gate still refuses it here.
    if (TASK_ONLY_TOOLS.has(exec.name)) return { kind: 'deny', reason: `${exec.name} belongs to task runs; dispatch a dot_task instead.` }
    const entry = caps.appliedFor(dot)?.get(exec.name)
    if (!entry) return { kind: 'deny', reason: `The extra capability ${exec.name} was not applied to this segment.` }
    const live = caps.liveGrant(entry.chain)
    if (live !== 'ask' && live !== 'auto') return { kind: 'deny', reason: `The extra capability ${exec.name} is off.` }
    const scheduled = this.hostScheduleGate(exec)
    if (scheduled !== 'next') return scheduled
    if (live === 'auto') return 'next'
    const allowed = await this.askCapabilityApproval(exec, entry.chain)
    if (!allowed) return { kind: 'deny', reason: `The human declined ${exec.name}.` }
    // The human approved, but the grant may have been revoked while the card
    // was open — or in the instant after they answered. Re-resolve the live
    // state; an approval only counts while the grant still exists.
    const reapplied = caps.appliedFor(dot)?.get(exec.name)
    if (!reapplied) return { kind: 'deny', reason: `The extra capability ${exec.name} was not applied to this segment.` }
    const still = caps.liveGrant(reapplied.chain)
    if (still !== 'ask' && still !== 'auto') return { kind: 'deny', reason: `The extra capability ${exec.name} is off.` }
    return this.hostScheduleGate(exec)
  }

  /**
   * Host schedule_create/edit with target this_session (or a Dorothy segment
   * id) cannot be delivered: the controller refuses subagent-origin sessions,
   * and a later segment no longer uses that id. Reminders for Dorothy herself
   * go through `dot_schedule`.
   */
  private hostScheduleGate(exec: { readonly name: string; readonly arguments?: unknown }): GateVerdict {
    if (!HOST_SCHEDULE_MUTATORS.has(exec.name)) return 'next'
    const ids = new Set<string>()
    if (this.store.dotSessionId) ids.add(this.store.dotSessionId)
    if (this.store.segment?.sessionId) ids.add(this.store.segment.sessionId)
    for (const past of this.store.pastSegments) ids.add(past.sessionId)
    if (!hostScheduleTargetsDot(exec.arguments, ids)) return 'next'
    return { kind: 'deny', reason: `Host schedule tools cannot deliver to Dorothy's hidden session (this_session or a Dorothy segment id). Use ${TOOL.schedule} so the reminder follows the current conversation segment.` }
  }

  /**
   * A human-only approval card in dot's own panel for one `ask`-granted call.
   * It bypasses the relay path, which skips dot's own session; the abort
   * signal of the waiting call withdraws the request, and the card is expired
   * when it ends unanswered.
   */
  private async askCapabilityApproval(exec: { readonly name: string; readonly callId?: string; readonly arguments?: unknown; readonly signal?: AbortSignal }, chain: readonly string[]): Promise<boolean> {
    const sessionId = this.store.dotSessionId
    if (!sessionId || this.closing) return false
    const args = exec.arguments === undefined ? undefined : typeof exec.arguments === 'string' ? exec.arguments : JSON.stringify(exec.arguments)
    const opened = this.pending.open({
      kind: 'approval',
      sessionId,
      subject: exec.name,
      ...(args !== undefined ? { detail: args } : {}),
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
      humanRequired: true,
    })
    if (!this.pending.get(opened.id)) return false
    this.openCapabilityAsks.set(opened.id, { chain, withdraw: opened.withdraw })
    let cardId: string | undefined
    try {
      await this.saveApprovalDetail({ requestId: opened.id, sessionId, ...(exec.callId !== undefined ? { callId: exec.callId } : {}), toolName: exec.name, ...(args !== undefined ? { arguments: args } : {}) })
      const copy = approvalCardCopy(this.locale)
      const presentation = await this.cards.present({ title: copy.title, interactive: true, view: { type: 'stack', children: [
        { type: 'text', text: `${copy.title} ${opened.id}\n${copy.request}: ${exec.name}${args ? `\n${clip(args, 1200)}` : ''}` },
        { type: 'confirm', id: 'approval', confirmLabel: copy.approve, cancelLabel: copy.deny },
      ] } }, `capability:${opened.id}`, opened.id)
      cardId = presentation.viewId
    } catch (error) {
      this.options.log?.(`dsh-dot: capability approval card failed: ${messageOf(error)}`)
      this.openCapabilityAsks.delete(opened.id)
      opened.withdraw()
      return false
    }
    const answer = await opened.settled
    this.openCapabilityAsks.delete(opened.id)
    if (cardId !== undefined && answer === undefined) await this.store.expireCard(cardId).catch(error => this.options.log?.(`dsh-dot: capability card expiry was not saved: ${messageOf(error)}`))
    return answer?.kind === 'approval' && answer.allow === true
  }

  /** The dot-local MCP servers plus the recommended catalog the MCP page draws. */
  async mcpServersView(): Promise<DotMcpListView> {
    const servers = this.store.settings.mcpServers ?? {}
    const statuses = sharedDotMcp().servers
    const views: DotMcpServerView[] = []
    for (const [name, row] of Object.entries(servers)) {
      const refs = mcpCredentialRefs(row)
      let credential: DotMcpServerView['credential']
      if (refs.length > 0) {
        const info = await this.options.credentials?.describe?.(refs[0]!).catch(() => undefined)
        credential = { ref: refs[0]!, configured: info?.configured === true, ...(info?.masked !== undefined ? { masked: info.masked } : {}) }
      }
      const status = statuses.get(name) ?? (row.enabled ? undefined : { state: 'off' })
      const catalogEntry = row.catalog === undefined ? undefined : MCP_CATALOG.find(entry => entry.id === row.catalog)
      views.push({
        name, url: row.url, enabled: row.enabled,
        auth: refs.length > 0 ? 'token' : 'none',
        ...(row.catalog !== undefined ? { catalog: row.catalog } : {}),
        ...(catalogEntry?.tokenUrl !== undefined ? { tokenUrl: catalogEntry.tokenUrl } : {}),
        ...(credential !== undefined ? { credential } : {}),
        ...(status !== undefined ? { status } : {}),
      })
    }
    const catalog = MCP_CATALOG.filter(entry => !(entry.id in servers)).map(entry => ({
      id: entry.id, name: entry.name, about: entry.about, url: entry.url, auth: entry.auth,
      ...(entry.headers !== undefined ? { headers: entry.headers } : {}),
      ...(entry.tokenUrl !== undefined ? { tokenUrl: entry.tokenUrl } : {}),
      ...(entry.tokenHelp !== undefined ? { tokenHelp: entry.tokenHelp } : {}),
    }))
    const globals = [...(this.options.globalMcpNames?.() ?? [])].sort((a, b) => a.localeCompare(b))
    return { servers: views, catalog, globals }
  }

  /** The catalog, grants, and applied state the settings view draws. */
  async capabilitiesView(): Promise<CapabilityCatalogView> {
    const caps = this.options.capabilities
    const grants = this.store.settings.capabilities?.grants ?? {}
    const base = caps ? await caps.catalog() : { locked: [], groups: [] }
    const applied = caps?.appliedFor(this.store.dotSessionId)
    return { ...base, grants, applied: Object.fromEntries([...applied ?? []].map(([name, resolved]) => [name, resolved.grant])) }
  }

  /** Compact text tree of the catalog for dot_capabilities list. */
  async listCapabilities(): Promise<string> {
    const caps = this.options.capabilities
    if (!caps) return 'No capability catalog exists on this host.'
    const { locked, groups } = await caps.catalog()
    const grants = this.store.settings.capabilities?.grants ?? {}
    const applied = caps.appliedFor(this.store.dotSessionId)
    const lines = [`Locked dot tools (always on; cannot be granted or revoked): ${locked.length} inherited tools.`]
    if (groups.length === 0) lines.push('No extra capabilities are currently installed.')
    const row = (group: CapabilityGroupView, parents: readonly string[], indent: string) => {
      const grant = grants[group.id]
      // Only the host and builtin parent rows are display-only: their tools answer to child/per-tool grants.
      const displayOnly = group.kind === 'host' || group.id === 'builtin'
      const selector = displayOnly
        ? '(per-tool grants only)'
        : isTaskOnlySelector(group.id, groups)
          ? '(task-only: runs use it; never applied to dot)'
          : `[${group.id}] grant=${grant ?? 'inherited'}`
      lines.push(`${indent}${group.label} ${selector}${group.missing === true ? ' UNAVAILABLE' : ''}`)
      const chain = displayOnly ? parents : [group.id, ...parents]
      for (const tool of group.tools) {
        if (tool.missing === true) { lines.push(`${indent}  ${tool.name} — UNAVAILABLE (grant kept)`); continue }
        if (tool.taskOnly === true) {
          lines.push(`${indent}  ${tool.name} — grant=off (task-only: runs use it; never applied to dot)`)
          continue
        }
        let effective: string | undefined
        for (const selector of [`tool:${tool.name}`, ...chain]) { if (grants[selector] !== undefined) { effective = grants[selector]; break } }
        const flags = [tool.conditional ? 'conditional (when-gate bypassed while granted)' : '', applied?.has(tool.name) ? `applied=${applied.get(tool.name)?.grant}` : 'not applied this segment'].filter(Boolean).join(', ')
        lines.push(`${indent}  ${tool.name} — grant=${effective ?? 'off'}${flags ? ` (${flags})` : ''}`)
      }
      for (const child of group.children ?? []) row(child, chain, `${indent}  `)
    }
    for (const group of groups) row(group, [], '- ')
    lines.push(`Propose a change with action=propose; grants apply from the next segment and need human approval.`)
    return lines.join('\n')
  }

  /**
   * Queue a grant change for human approval. A well-shaped selector for a
   * tool that is not installed yet is still accepted; a selector naming a
   * locked dot tool is not.
   */
  async proposeCapability(input: { readonly selector: string; readonly grant: CapabilityGrant; readonly reason: string }): Promise<string> {
    const caps = this.options.capabilities
    if (!caps) throw new DotError('dot/invalid', 'no capability catalog exists on this host')
    const selector = input.selector.trim()
    if (selector === 'host' || selector === 'builtin') throw new DotError('dot/invalid', 'unattributed tools are granted one by one with tool:<name> or prefix:<segment>; there is no host-wide grant')
    if (!/^(tool|mcp|plugin|prefix|builtin):/.test(selector)) throw new DotError('dot/invalid', 'selector must be tool:<name>, mcp:<server>, plugin:<bundle>[#<entry>], builtin:<id>, or prefix:<segment>')
    if (selector.startsWith('tool:') && caps.locked.includes(selector.slice(5))) throw new DotError('dot/invalid', `${selector.slice(5)} is a locked dot tool; it is always on and cannot be granted`)
    let groups: readonly CapabilityGroupView[] | undefined
    try { groups = (await caps.catalog()).groups } catch { groups = undefined }
    if (isTaskOnlySelector(selector, groups)) {
      const name = selector.startsWith('tool:') ? selector.slice(5) : selector
      throw new DotError('dot/invalid', `${name} belongs to task runs; dispatch a dot_task instead.`)
    }
    if (!['off', 'ask', 'auto'].includes(input.grant)) throw new DotError('dot/invalid', 'grant must be off, ask, or auto')
    const grants = { ...this.store.settings.capabilities?.grants, [selector]: input.grant }
    return this.selfSettings.propose({ field: 'capabilities', value: { grants }, reason: input.reason })
  }

  /**
   * Persist a plugin installation proposal for human approval. The card is a
   * review shortcut; the durable row survives restarts and stays reviewable in
   * Settings > Proposed changes.
   */
  async proposeInstall(input: { readonly spec: string; readonly version?: string; readonly reason: string }): Promise<string> {
    const pm = this.options.capabilities?.pluginManager()
    if (typeof pm?.inspect !== 'function' || typeof pm.installBundle !== 'function') throw new DotError('dot/invalid', 'this host cannot install plugins')
    const name = input.spec.trim()
    const given = input.version?.trim() ?? ''
    if (!NPM_NAME.test(name)) throw new DotError('dot/invalid', `${name || 'spec'} is not an npm package name`)
    const sessionId = this.store.dotSessionId
    if (!sessionId) throw new DotError('dot/invalid', 'dot has no session yet')
    if (this.store.pendingProposalWhere(row => row.target.kind === 'install' && row.target.name === name)) throw new DotError('dot/proposal-exists', `an install proposal for ${name} already waits for the human`)
    let bundles
    try { bundles = await pm.listBundles() } catch (error) { throw new DotError('dot/unavailable', `cannot check installed bundles: ${messageOf(error)}`) }
    const existing = bundles.find(bundle => bundle.name === name)
    if (existing?.installed === true) throw new DotError('dot/invalid', `${name} is already installed`)
    if (existing?.readOnlyReason !== undefined) throw new DotError('dot/invalid', `${name} is a protected bundle managed by the host`)
    // An official on-demand row already pins the exact spec and version the
    // host offers; anything else official stays off-limits to dot.
    const official = existing?.official === true ? existing.installTarget : undefined
    if (existing !== undefined && existing.official === true && official === undefined) throw new DotError('dot/invalid', `${name} is a protected bundle managed by the host`)
    let spec: string
    let version: string
    let description: string | undefined
    if (official !== undefined) {
      if (given !== '' && given !== official.version) throw new DotError('dot/invalid', `the official ${name} build is ${official.version}; got "${given}"`)
      spec = official.spec
      version = official.version
      description = existing?.description
    } else {
      if (!EXACT_VERSION.test(given)) throw new DotError('dot/invalid', `version must be exact, e.g. 1.2.3; got "${given || 'none'}"`)
      version = given
      spec = `${name}@${version}`
      let inspection
      try { inspection = await pm.inspect(spec) } catch (error) { throw new DotError('dot/unavailable', `inspection failed: ${messageOf(error)}`) }
      if (inspection.status === 'refused') throw new DotError('dot/invalid', `${spec} refused (${inspection.problem}): ${inspection.reason}`)
      if (inspection.bundle === false) throw new DotError('dot/invalid', `${spec} declares no dsh bundle`)
      description = inspection.status === 'accepted' ? inspection.description : undefined
    }
    let id = ''
    do { id = `inst-${randomUUID().slice(0, 6)}` } while (this.store.proposal(id))
    const proposal: Proposal = {
      id,
      source: 'dot',
      target: { kind: 'install', name, version, spec, ...(description !== undefined ? { description } : {}) },
      before: null,
      after: `${name}@${version}`,
      reason: input.reason,
      status: 'pending',
      createdAt: this.now(),
    }
    await this.store.putProposal(proposal)
    try {
      const copy = approvalCardCopy(this.locale)
      await this.cards.present({ title: t(this.locale, 'sCapInstallTitle'), interactive: true, view: { type: 'stack', children: [
        { type: 'text', text: `${t(this.locale, 'sCapInstallTitle')} ${id}\n${copy.request}: ${name}@${version}${description ? `\n${clip(description, 600)}` : ''}\n${input.reason}` },
        { type: 'confirm', id: 'approval', confirmLabel: copy.approve, cancelLabel: copy.deny },
      ] } }, `proposal:${id}`, undefined, { proposalId: id })
    } catch (error) {
      this.options.log?.(`dsh-dot: install proposal card was not presented: ${messageOf(error)}`)
    }
    return `Install proposal ${id} for ${name}@${version} waits for the human in dot's panel (the card or Settings > Proposed changes). It survives restarts; nothing installs until they approve, and you will be told the outcome.`
  }

  /** Expire review cards bound to a decided proposal; expiry is best-effort. */
  private async expireProposalCards(id: string): Promise<void> {
    for (const card of this.store.cards) {
      if (card.proposalId !== id || card.expired || card.answer) continue
      await this.store.expireCard(card.id).catch(error => this.options.log?.(`dsh-dot: proposal card expiry was not saved: ${messageOf(error)}`))
    }
  }

  /** Dorothy can decide only reflection's recipe proposals. */
  async decideProposal(id: string, allow: boolean, actor: 'human' | 'dot' = 'human'): Promise<string> {
    return this.track(async () => {
      let installApproval: { readonly proposal: Proposal; readonly pm: CapabilityPluginManager; readonly decidedAt: number } | undefined
      const decision = await this.serial(async () => {
        try {
          const proposal = this.store.proposal(id)
          if (!proposal) throw new DotError('dot/unknown-proposal', `unknown proposal ${id || '(missing id)'}`)
          if (actor === 'dot' && (proposal.target.kind !== 'recipe' || proposal.source !== 'reflection')) {
            throw new DotError('dot/invalid', 'Dorothy can only decide reflection recipe proposals')
          }
          if (proposal.status !== 'pending') throw new DotError('dot/invalid', `proposal ${id} is already ${proposal.status}`)
          if (proposal.target.kind === 'setting') return await this.selfSettings.decideNow(proposal, allow)
          if (proposal.target.kind === 'recipe') return { message: await this.decideRecipeProposalNow(proposal, allow, actor), changed: false }
          if (this.installingProposals.has(id)) throw new DotError('dot/invalid', `proposal ${id} is already being installed`)
          if (!allow) return { message: await this.decideInstallProposalNow(proposal, false), changed: false }
          const pm = this.options.capabilities?.pluginManager()
          if (typeof pm?.installBundle !== 'function') return { message: await this.decideInstallProposalNow(proposal, true), changed: false }
          this.installingProposals.add(id)
          installApproval = { proposal, pm, decidedAt: this.now() }
          return { message: '', changed: false }
        } finally {
          const current = this.store.proposal(id)
          if (current && current.status !== 'pending') await this.expireProposalCards(id)
        }
      })
      if (installApproval) return await this.finishInstallProposalNow(installApproval.proposal, installApproval.pm, installApproval.decidedAt)
      if (decision.changed) await this.settingsChanged()
      return decision.message
    })
  }

  async undoSettingProposal(id: string): Promise<string> {
    return this.track(async () => {
      const message = await this.serial(async () => {
        const proposal = this.store.proposal(id)
        if (!proposal) throw new DotError('dot/unknown-proposal', `unknown proposal ${id || '(missing id)'}`)
        return this.selfSettings.undoNow(proposal)
      })
      await this.settingsChanged()
      return message
    })
  }

  checkMcpSettings(previous: DotSettings, next: DotSettings): void {
    const globals = new Set(this.options.globalMcpNames?.())
    const clash = Object.keys(next.mcpServers ?? {}).find(name => !Object.hasOwn(previous.mcpServers ?? {}, name) && globals.has(name))
    if (clash !== undefined) throw new DotError('dot/mcp-global-conflict', `an MCP server named ${clash} is already connected globally; grant it under extra capabilities instead`)
  }

  async releaseRemovedMcpCredentials(previous: DotSettings, next: DotSettings): Promise<void> {
    const removed = Object.entries(previous.mcpServers ?? {}).filter(([name]) => !Object.hasOwn(next.mcpServers ?? {}, name))
    const retained = new Set(Object.values(this.store.settings.mcpServers ?? {}).flatMap(mcpCredentialRefs))
    for (const ref of dotOwnedCredentialRefs(removed.map(([, row]) => row))) {
      if (retained.has(ref)) continue
      try { await this.options.credentials?.unset?.(ref) } catch { /* best effort */ }
    }
  }

  /** Decline an install proposal, or fail it immediately when this host has no installer. */
  private async decideInstallProposalNow(proposal: Proposal, allow: boolean): Promise<string> {
    if (proposal.target.kind !== 'install') throw new DotError('dot/invalid', `proposal ${proposal.id} is not an install proposal`)
    const { name, version } = proposal.target
    const sessionId = this.store.dotSessionId
    const decidedAt = this.now()
    const notice = (text: string) => {
      if (sessionId) this.notify({ sessionId, kind: 'turn-end', text, at: this.now() }, true)
    }
    if (!allow) {
      await this.store.putProposal({ ...proposal, status: 'declined', decidedAt })
      const text = `Install proposal ${proposal.id}: the human declined installing ${name}@${version}.`
      notice(text)
      return text
    }
    const outcome = 'this host cannot install plugins'
    await this.store.putProposal({ ...proposal, status: 'failed', decidedAt, outcome })
    const text = `Install proposal ${proposal.id}: approved install of ${name}@${version} cannot run: this host cannot install plugins.`
    notice(text)
    return text
  }

  /** Run the install download outside the serial lane, then persist and publish its outcome. */
  private async finishInstallProposalNow(proposal: Proposal, pm: CapabilityPluginManager, decidedAt: number): Promise<string> {
    if (proposal.target.kind !== 'install') throw new DotError('dot/invalid', `proposal ${proposal.id} is not an install proposal`)
    const { name, version, spec } = proposal.target
    try {
      const sessionId = this.store.dotSessionId
      const notice = (text: string) => {
        if (sessionId) this.notify({ sessionId, kind: 'turn-end', text, at: this.now() }, true)
      }
      let text: string
      let outcome: string
      let failed = false
      try {
        const result = await pm.installBundle!(spec, { enabled: true, expected: { name, version }, requestId: proposal.id })
        if (result.error !== undefined || result.application === 'failed' || result.application === 'cancelled' || result.changed !== true) {
          failed = true
          outcome = `${result.error?.code ?? result.application}${result.error?.diagnostic ? ` — ${clip(result.error.diagnostic, 400)}` : ''}`
          text = `Install proposal ${proposal.id}: the human approved installing ${name}@${version}, but the install failed: ${outcome}`
        } else {
          outcome = `Installed ${result.bundle ?? name}@${result.version ?? version}`
          text = `Install proposal ${proposal.id}: ${outcome} — the human approved the install. Its tools now appear in dot_capabilities (action=list) and stay off until granted; grants apply from the next segment.`
        }
      } catch (error) {
        failed = true
        outcome = clip(messageOf(error), 400)
        text = `Install proposal ${proposal.id}: the human approved installing ${name}@${version}, but the install failed: ${messageOf(error)}`
      }
      await this.store.putProposal({ ...proposal, status: failed ? 'failed' : 'approved', decidedAt, outcome })
      notice(text)
      await this.expireProposalCards(proposal.id)
      return text
    } finally {
      this.installingProposals.delete(proposal.id)
    }
  }

  presentCard(shown: ShownView, callId: string, approvalId?: string) {
    return this.serial(async () => {
      if (approvalId) {
        const request = this.pending.get(approvalId)
        if (!request || request.kind !== 'approval') throw new DotError('dot/unknown-request', 'approval is no longer pending')
        const copy = approvalCardCopy(this.locale)
        shown = { title: copy.title, interactive: true, view: { type: 'stack', children: [
          { type: 'text', text: `${copy.title} ${request.id}\n${copy.session}: ${request.sessionId}\n${copy.request}: ${request.subject}${request.detail ? `\n${clip(request.detail, 1200)}` : ''}` },
          { type: 'confirm', id: 'approval', confirmLabel: copy.approve, cancelLabel: copy.deny },
        ] } }
      }
      const presentation = await this.cards.present(shown, callId, approvalId)
      await this.store.noteConversation(this.now(), true)
      return presentation
    })
  }

  answerCard(id: string, action: string, values: unknown): Promise<{ notificationPending: boolean }> {
    return this.track(() => this.cards.answer(id, action, values, async (card, answer) => {
      if (card.proposalId) {
        if (answer.action !== 'approval' || typeof answer.values.confirmed !== 'boolean') throw new DotError('dot/invalid-answer', 'invalid approval decision')
        await this.decideProposal(card.proposalId, answer.values.confirmed)
        return false
      }
      if (card.approvalId) {
        if (answer.action !== 'approval' || typeof answer.values.confirmed !== 'boolean') throw new DotError('dot/invalid-answer', 'invalid approval decision')
        // A capability approval belongs to dot's own session; its answer resolves the waiting call, nothing is spoken into the chat.
        const own = this.pending.get(card.approvalId)?.sessionId === this.store.dotSessionId
        this.answerHumanApproval(card.approvalId, answer.values.confirmed)
        if (own) return false
        try { await this.say('card reply', { card, answer }); return false }
        catch (error) {
          this.options.log?.(`dsh-dot: approval committed, notification failed: ${messageOf(error)}`)
          this.emit({ event: DOT_TRACE.approvalNotifyFailed, level: 'warn', message: 'Approval notification failed.', ...(card.approvalId ? { data: { requestId: card.approvalId } } : {}) })
          return true
        }
      }
      await this.say('card reply', { card, answer })
      return false
    }))
  }

  retryCardNotification(id: string): Promise<void> { return this.track(() => this.retryCardNotificationNow(id)) }

  private async retryCardNotificationNow(id: string): Promise<void> {
    const card = this.store.cards.find(row => row.id === id)
    if (!card?.approvalId || !card.answer || !card.notificationPending) throw new DotError('dot/invalid', 'no pending approval notification')
    if (this.retryingCardNotifications.has(id)) throw new DotError('dot/invalid', 'notification retry already in progress')
    this.retryingCardNotifications.add(id)
    try {
      await this.say('card reply', { card, answer: card.answer })
      await this.store.setCardNotificationPending(id, false)
    } finally { this.retryingCardNotifications.delete(id) }
  }

  /**
   * The settings changed. A segment dot has not answered in takes the new
   * persona and model at once; any other keeps what it started with and is
   * left before the next delivery.
   */
  settingsChanged(): Promise<void> {
    this.ensureDotFailure = undefined
    this.armIdleCheck()
    this.updates.settingsChanged()
    this.githubPoller.settingsChanged()
    // The ds-dot/mcp preset row reconciles its mounts against the new settings.
    sharedDotMcp().onSettingsChanged?.()
    // A grant revoked while its approval card waits settles the ask at once:
    // the call denies and the card expires through the unanswered path. This
    // runs outside the serial lane so a queued settings write cannot stall
    // withdrawal behind itself.
    const caps = this.options.capabilities
    if (caps) {
      for (const [id, ask] of [...this.openCapabilityAsks]) {
        const grant = caps.liveGrant(ask.chain)
        if (grant !== 'ask' && grant !== 'auto') {
          this.openCapabilityAsks.delete(id)
          ask.withdraw()
        }
      }
    }
    return this.serial(async () => {
      await this.noteCoreSettingsChanged()
      const dot = this.store.dotSessionId
      if (!dot) return
      await this.dueBeforeDelivery(dot)
      this.applyModel(dot)
      // A new TTL moves the armed ping without resetting the stretch's count.
      if (this.keepalive) this.scheduleKeepalive(this.keepalive)
    }).catch(error => { this.options.log?.(`dsh-dot: settings not applied to dot's session: ${messageOf(error)}`) })
  }

  /**
   * The model Settings edits for cache TTL. While a ping is armed this is the
   * live session's model, so 0 pauses the stretch that is actually paying.
   * Otherwise it is the next-request model.
   */
  keepaliveInfo(): KeepaliveInfo | undefined {
    const armed = this.keepalive
    const model = (armed && this.host.sessionModel?.(armed.sessionId)) || this.host.dotModel()
    if (!model) return undefined
    return {
      provider: model.provider,
      model: model.model,
      minutes: cacheTtlMinutes(this.store.settings, model.provider, model.model),
      defaultMinutes: defaultCacheTtl(model.provider, model.model),
    }
  }

  /**
   * dot went idle. A segment past the rollover line is left right away, while
   * its prompt is still cached and before the next message has to wait for it.
   */
  onDotIdle(sessionId: string): Promise<void> {
    if (this.closing || !this.isDot(sessionId)) return Promise.resolve()
    this.idleSince ??= this.now()
    this.batcher.wake()
    this.armIdleCheck()
    const decided = this.serial(async (): Promise<{ readonly reason: RolloverReason; readonly events: readonly RawEvent[] } | undefined> => {
      if (!this.isDot(sessionId) || !this.store.segment || this.host.isRunning(sessionId)) return undefined
      // No turn is in flight here, so no tool call can still read the provenance of the one that just ended.
      if (this.turnOrigin?.sessionId === sessionId) this.turnOrigin = undefined
      const events = await this.host.readEvents(sessionId)
      await this.settleNoticeReads(sessionId, events)
      this.recheckUnreadNotices(sessionId)
      const latest = transcriptRows(events).filter(row => row.role === 'dot').at(-1)
      if (latest) await this.store.noteConversation(latest.at, true)
      const requested = this.requestedSegment
      const view = await this.host.dotContext(sessionId)
      const handoff = handoffTokens(this.store.segment?.opening)
      let reason: RolloverReason | undefined = requested ? 'dot-requested' : reasonAfterTurn(view, handoff)
      if (!requested && reason === 'context-full' && this.contextFullStalls(sessionId, events)) reason = undefined
      if (!reason) {
        if (!requested && rolloverBlocked(view, handoff) && this.rolloverBlockedWarnedSession !== sessionId) {
          this.rolloverBlockedWarnedSession = sessionId
          const fixed = view.breakdown!.system + view.breakdown!.tools - handoff
          this.options.log?.(`dsh-dot: rollover skipped for ${sessionId}: the fixed prompt (${fixed} tokens) is at least half of the rollover line (${view.rolloverAt}); trim [agreements] or pinned cognition`)
        }
        this.armKeepalive(sessionId, this.repliedInEvents(events).replied)
        return undefined
      }
      this.cancelKeepalive()
      return { reason, events }
    })
    return decided.then(decision => {
      if (!decision) return
      return this.rolloverOffLane(sessionId, decision.reason, decision.events).then(() => undefined)
    }).catch(error => { this.options.log?.(`dsh-dot: segment check failed: ${messageOf(error)}`) })
  }

  async stop(): Promise<void> {
    const dot = this.store.dotSessionId
    if (dot) await this.host.stop(dot)
  }

  /** Context view of dot's live segment, with cumulative token totals across segments. */
  async contextView(): Promise<DotContextView> {
    const id = await this.ensureDot()
    const segment = this.store.segment
    if (segment && segment.sessionId === id && segment.persona !== personaSection(this.store.settings, this.locale) && !this.host.isRunning(id)) {
      await this.refreezeIfUnreplied(id).catch(() => undefined)
    }
    const raw = await this.host.dotContext(id)
    const visible = this.visibleContext(raw, id)
    const sections = this.contextSections()
    if (!visible.live) return { ...visible, sections }
    const segmentRaw = visible.usage ?? usageFromEvents(await this.host.readEvents(id).catch(() => []))
    return {
      ...visible,
      sections,
      usage: combineUsage(segmentRaw, id, this.store.usageCarry, this.store.usageOffset),
    }
  }

  /** A context-full segment already full after its first inbound turn cannot be relieved by another move; latch it. */
  private contextFullStalls(sessionId: string, events: readonly RawEvent[]): boolean {
    if (this.contextFullStalled === sessionId) return true
    if (this.store.segment?.reason !== 'context-full') return false
    if (inboundMessageCount(events) > 1) return false
    this.contextFullStalled = sessionId
    this.options.log?.(`dsh-dot: rollover skipped for ${sessionId}: this segment opened after a context-full rollover and is already full after its first turn; in-place compaction continues instead`)
    return true
  }

  /** Whether the context-full move is held back: either the fixed prefix is too large, or this session already showed the move cannot make room. */
  private rolloverHeld(view: DotContextView, sessionId: string): boolean {
    return rolloverBlocked(view, handoffTokens(this.store.segment?.opening)) || this.contextFullStalled === sessionId
  }

  /** Hide the rollover line whenever the current session is not allowed to take it. */
  private visibleContext(raw: DotContextView, sessionId: string): DotContextView {
    if (!this.rolloverHeld(raw, sessionId)) return raw
    const { rolloverAt: _rolloverAt, ...rest } = raw
    return rest
  }

  /** The frozen prompt blocks of the current segment, or the live text before a segment exists. */
  private contextSections(): DotContextSections {
    const segment = this.store.segment
    if (segment) return { persona: segment.persona, agreements: segment.agreements ?? '', cognition: segment.cognition ?? '', handoff: segment.opening ?? '' }
    return { persona: personaSection(this.store.settings, this.locale), agreements: this.currentAgreementsBlock(), cognition: this.currentCognitionBlock(), handoff: '' }
  }

  /** Zero cumulative token usage while keeping the current segment intact. */
  clearUsage(): Promise<DotContextView> {
    return this.serial(async () => {
      const id = await this.ensureDot()
      const raw = await this.host.dotContext(id)
      const visible = this.visibleContext(raw, id)
      const segmentRaw = raw.usage ?? usageFromEvents(await this.host.readEvents(id).catch(() => []))
      await this.store.clearUsage(id, segmentRaw)
      return visible.live ? { ...visible, usage: ZERO_USAGE } : visible
    })
  }

  /** A model tool cannot release its own live session; move after the turn commits. */
  requestSegment(focus?: string): string {
    if (!this.store.dotSessionId) throw new DotError('dot/not-ready', 'your conversation is not ready yet')
    this.requestedSegment = { ...focus?.trim() ? { focus: focus.trim().slice(0, 1000) } : {} }
    return 'A fresh segment will start when this turn ends. Finish your reply normally; it will be carried into the handoff.'
  }

  previewFactoryReset(): FactoryResetPreview {
    this.assertOpen()
    const issued = issueFactoryResetToken(this.now())
    this.resetArmed = issued
    // Only worktrees a change's isolation record points at are reset candidates;
    // unknown dirs under <homeDir>/worktrees never count and are never touched.
    const worktrees = this.store.work.listChanges()
      .filter(change => change.isolation?.kind === 'worktree' && existsSync(change.isolation.worktree))
      .length
    return {
      ...factoryResetCounts(this.store, this.inbox.list().length, worktrees),
      token: issued.token,
      expiresAt: issued.expiresAt,
      archiveSessionIds: factoryResetArchiveIds(this.store),
    }
  }

  /**
   * Restore factory settings. Archives sessions Dorothy opened (not the
   * human's own), wipes her ledger, and starts a clean session.
   */
  confirmFactoryReset(token: string): Promise<FactoryResetResult> {
    this.assertOpen()
    const error = factoryResetTokenError(this.resetArmed, token, this.now())
    this.resetArmed = undefined
    if (error) return Promise.reject(new DotError('dot/invalid', error))
    // Validate and close the lifecycle gate before waiting on anything. The
    // drain deliberately happens outside this.serial: a tracked operation may
    // itself be waiting for that lane, and holding the lane here would deadlock.
    this.updates.interrupt()
    this.resetting = true
    this.usageStopped = true
    return (async () => {
      let drainCompleted = false
      try {
        await this.drainFactoryResetWork()
        drainCompleted = true
        // Entering the lane only after the independent drain gives earlier
        // serialized operations their happens-before ordering without letting
        // a lane-waiting tracked operation deadlock the barrier.
        return await this.serial(() => this.runFactoryReset())
      } catch (failure) {
        this.updates.settingsChanged()
        throw failure
      } finally {
        this.resetting = false
        this.usageStopped = false
        if (!this.closing) {
          // Only a completed drain proves the old self-deploy chain settled;
          // a partial drain stays fail-closed instead of re-arming too early.
          if (drainCompleted) this.selfDeployAbort = new AbortController()
          // refresh is a no-op before start() and after dispose(); on a reset
          // failure it restores the clock whose pre-reset records survived.
          this.reminders.refresh()
        }
      }
    })()
  }

  /** Drain independent background channels whose writes must not cross the artifact wipe. */
  private async drainFactoryResetWork(): Promise<void> {
    this.selfDeployAbort.abort()
    this.lifecycle.abortAllQuietWaits(this.now(), 'factory-reset')
    if (this.usageHandle !== undefined) { this.timer.clear(this.usageHandle); this.usageHandle = undefined }
    this.reminders.cancel()
    this.updates.interrupt()
    await this.reflection.cancelActive()
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight])
    }
    await Promise.allSettled([
      this.watchedSync,
      this.knowledgeLane,
      this.selfDeployChain,
      this.usagePass,
    ])
  }

  private async runFactoryReset(): Promise<FactoryResetResult> {
    if (this.inFlight.size > 0) {
      throw new DotError('dot/reset-busy', 'factory reset cannot start while tracked work is still in flight')
    }
    // confirmFactoryReset closed the usage gate before the independent drain;
    // it reopens only after this body succeeds or fails.
    this.resetGeneration += 1
    this.taskMerges.clear()
    try {
      const archiveIds = factoryResetArchiveIds(this.store)
      // The ownership list includes confirmed and uncertain host calls, but not
      // placeholder ids belonging to reservations that never reached the host.
      const stopIds = new Set(archiveIds)
      const unsettled: string[] = []
      for (const sessionId of stopIds) {
        const gap = factoryResetStopGap(sessionId, await this.proveFactoryResetStopped(sessionId))
        if (gap) unsettled.push(gap)
      }
      if (unsettled.length > 0) {
        throw new DotError(
          'dot/reset-busy',
          `factory reset aborted: ${unsettled.length} session(s) not settled (${unsettled.join('; ')}). Stop them first, then retry.`,
        )
      }
      this.idleChecker.cancel()
      this.cancelFakeRunningTimer()
      this.cancelKeepalive()
      this.lastKeepaliveAt = undefined
      const archived: string[] = []
      const archiveFailed: { sessionId: string; message: string }[] = []
      for (const sessionId of archiveIds) {
        try {
          await this.host.archive(sessionId)
          archived.push(sessionId)
        } catch (failure) {
          archiveFailed.push({ sessionId, message: messageOf(failure) })
          this.options.log?.(`dsh-dot: factory reset did not archive ${sessionId}: ${messageOf(failure)}`)
        }
      }
      if (archiveFailed.length > 0) {
        throw new DotError('dot/reset-incomplete', `Factory reset is incomplete: sessions were stopped, but ${archiveFailed.length} could not be archived (${archiveFailed.map(row => `${row.sessionId}: ${row.message}`).join('; ')}). Dorothy's records and settings are retained. Request a new preview to retry.`)
      }
      // Keep the ledger until external cleanup succeeds, so a failed reset can be
      // retried with its original session ownership and cleanup scope still known.
      try {
        await this.options.peers?.clear()
        await this.inbox.clear()
        wipeArtifacts(this.options.homeDir)
        // Reset removes only the worktrees change records point at, with the
        // recorded repo and branch — never unknown dirs under home/worktrees.
        for (const change of this.store.work.listChanges()) {
          const isolation = change.isolation
          if (isolation?.kind !== 'worktree') continue
          // A failure here must propagate into dot/reset-incomplete so the
          // retained records let the human retry; do not swallow it.
          await removeTaskWorktree({ repoRoot: isolation.repoRoot, worktree: isolation.worktree, branch: isolation.branch, baseSha: isolation.baseSha }, this.git())
          await this.dropDeliveryRef(isolation)
        }
        for (const leftover of listTaskWorktrees(this.options.homeDir)) {
          this.options.log?.(`dsh-dot: factory reset left unmanaged dir ${leftover} under worktrees`)
        }
      } catch (failure) {
        throw new DotError('dot/reset-incomplete', `Factory reset is incomplete: sessions were stopped and archived, but cleanup failed (${messageOf(failure)}). Some files may already have been removed; Dorothy's records and settings are retained. Request a new preview to retry.`)
      }
      const activeLocale = this.currentLocale ?? this.store.uiLocale
      if (this.usageHandle !== undefined) { this.timer.clear(this.usageHandle); this.usageHandle = undefined }
      await this.usagePass
      // Dot-owned MCP tokens leave the host credential store with the servers.
      const mcpRefs = dotOwnedCredentialRefs(Object.values(this.store.settings.mcpServers ?? {}))
      const credentialsRetained: string[] = []
      const unsetCredential = this.options.credentials?.unset
      for (const ref of mcpRefs) {
        try {
          if (!unsetCredential) throw new Error('the host credentials service is unavailable')
          await unsetCredential(ref)
        } catch (failure) {
          credentialsRetained.push(ref)
          this.options.log?.(`dsh-dot: factory reset could not remove MCP credential ${ref}: ${messageOf(failure)}`)
        }
      }
      try {
        await this.store.factoryReset(this.now())
        sharedDotMcp().onSettingsChanged?.()
      } catch (failure) {
        throw new DotError('dot/reset-incomplete', `Factory reset is incomplete: sessions were archived and artifact files were removed, but clearing Dorothy's records failed (${messageOf(failure)}). Request a new preview to retry the remaining cleanup.`)
      }
      this.pending.reset()
      this.fakeRunningReports.clear()
      this.lastFakeCheckAt = undefined
      this.fileReceipts.clear()
      this.diffPriors.clear()
      this.lifecycle.clearAll(this.now())
      this.noticeReads.clear()
      this.noticeReadScans.clear()
      this.batcher.take()
      // A reset starts a new Dorothy conversation with factory settings; a
      // pre-reset values block must not surface there as if it were current.
      this.pendingSettingsUpdate = undefined
      this.acknowledgedCoreSettings = coreSettingsSnapshot(this.store.settings)
      try { await this.store.setCoreSettingsAcknowledged(this.acknowledgedCoreSettings) } catch (error) {
        this.options.log?.(`dsh-dot: factory core settings acknowledgement was not persisted: ${messageOf(error)}`)
      }
      this.emittedClosures.clear()
      this.turnOrigin = undefined
      await this.githubPollCursorStore.clear()
      this.releaseChildSeals()
      this.reminders.refresh()
      this.updates.settingsChanged()
      this.githubPoller.settingsChanged()
      this.homeRegistered = false
      this.ensuring = undefined
      this.ensureDotFailure = undefined
      this.requestedSegment = undefined
      if (activeLocale) await this.store.setUiLocale(activeLocale)
      let sessionId: string
      try {
        sessionId = await this.ensureDot()
      } catch (failure) {
        throw new DotError('dot/reset-incomplete', `Dorothy's data and settings were reset, but starting the new conversation failed (${messageOf(failure)}). Request a new preview to retry.`)
      }
      this.applyModel(sessionId)
      this.armIdleCheck()
      this.emit({
        event: DOT_TRACE.factoryReset,
        message: 'Restored Dorothy to factory settings.',
        sessionId,
        data: { archived: archived.length, archiveFailed: archiveFailed.length },
      })
      return { archived, archiveFailed, sessionId, at: this.now(), ...(credentialsRetained.length > 0 ? { credentialsRetained } : {}) }
    } finally {
      this.usageStopped = false
    }
  }

  /** Queue, agent idle, and owned jobs — the same facts finishSettled needs. Missing proof is UNKNOWN. */
  private async proveFactoryResetStopped(sessionId: string): Promise<FactoryResetStopEvidence> {
    if (typeof this.host.stopActivity === 'function') {
      try {
        const report = await this.host.stopActivity(sessionId)
        return { queueCleared: report.queueCleared, idle: report.idle, jobsSettled: report.jobsSettled }
      } catch (failure) {
        this.options.log?.(`dsh-dot: factory reset could not stop ${sessionId}: ${messageOf(failure)}`)
        return { queueCleared: false, idle: false, jobsSettled: 'unknown' }
      }
    }
    try { await this.host.stop(sessionId) } catch (failure) {
      this.options.log?.(`dsh-dot: factory reset could not stop ${sessionId}: ${messageOf(failure)}`)
    }
    return { queueCleared: false, idle: !this.host.isRunning(sessionId), jobsSettled: 'unknown' }
  }

  async inspectWorkspace(id?: string): Promise<string> {
    const home = await this.homeWorkspace().catch(error => { this.options.log?.(`dsh-dot: dot's own workspace is unavailable: ${messageOf(error)}`); return undefined })
    const rows = this.host.listWorkspaces()
    const key = id?.trim()
    const row = key ? rows.find(item => item.id === key) : home
    if (!row) throw new DotError('dot/unknown-workspace', key ? `no workspace ${key}` : 'no workspaces yet')
    const own = row.id === home?.id ? ' · your own workspace' : ''
    return [`Workspace ${row.id} "${row.title}"${own}`, `path: ${row.path}`, `sessions: ${row.sessionCount}`].join('\n')
  }

  async listWorkspaceFiles(id?: string, relPath?: string): Promise<string> {
    const home = await this.homeWorkspace().catch(error => { this.options.log?.(`dsh-dot: dot's own workspace is unavailable: ${messageOf(error)}`); return undefined })
    const rows = this.host.listWorkspaces()
    const key = id?.trim()
    const row = key ? rows.find(item => item.id === key) : home
    if (!row) throw new DotError('dot/unknown-workspace', key ? `no workspace ${key}` : 'no workspaces yet')
    try {
      const listed = await listWorkspaceTree(row.path, relPath?.trim() || '.')
      const truncated = listed.length >= WORKSPACE_LIST_MAX
      return [`Workspace ${row.id} "${row.title}" ${row.path}`, formatWorkspaceFiles(listed, truncated)].join('\n')
    } catch (error) {
      throw new DotError('dot/invalid', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Read-only file access for dot: relative paths stay inside the named (or her
   * own) workspace; absolute paths must land inside a registered workspace, a
   * change root, her home, chat attachments, or Office outputs. Refusals cover
   * symlink escapes, directories, binaries, files over 2 MiB, and credential-like paths.
   */
  async readWorkspaceFile(id: string | undefined, target: string | undefined, startLine?: number, maxLines?: number): Promise<string> {
    const home = await this.homeWorkspace().catch(error => { this.options.log?.(`dsh-dot: dot's own workspace is unavailable: ${messageOf(error)}`); return undefined })
    const rows = this.host.listWorkspaces()
    const trimmed = target?.trim() ?? ''
    if (!trimmed) throw new DotError('dot/invalid', 'read requires path')
    let baseDir: string | undefined
    if (!isAbsolute(trimmed)) {
      const key = id?.trim()
      const row = key ? rows.find(item => item.id === key) : home
      if (!row) throw new DotError('dot/unknown-workspace', key ? `no workspace ${key}` : 'no workspaces yet')
      baseDir = row.path
    }
    try {
      const read = await readWorkspaceText(this.readRoots(), baseDir, trimmed, { startLine, maxLines })
      const width = String(read.totalLines).length
      const numbered = read.lines.map((line, index) => `${String(read.start + index).padStart(width)}│${line}`)
      const header = `${read.path} — ${read.totalLines} line${read.totalLines === 1 ? '' : 's'} total, showing ${read.lines.length === 0 ? 'none' : `${read.start}–${read.end}`}`
      const note = read.truncated ? [`… truncated: ${read.totalLines - read.end} more line${read.totalLines - read.end === 1 ? '' : 's'}; call again with start_line=${read.end + 1}`] : []
      return [header, ...numbered, ...note].join('\n')
    } catch (error) {
      throw new DotError('dot/invalid', error instanceof Error ? error.message : String(error))
    }
  }

  /** Mechanical panel action: no model message, approval, or queued switch. */
  newSegment(): Promise<string> {
    return this.serial(async () => {
      const from = await this.ensureDot()
      if (this.host.isRunning(from)) throw new DotError('dot/running', 'stop the current turn before starting a new segment')
      const next = await this.rollover(from, 'manual')
      if (next === from) throw new DotError('dot/rollover-failed', 'a fresh session could not be started; the current segment is still active')
      return next
    })
  }

  /** Tool proposals and human decisions share the delivery/rollover lane. */
  serialSettings<T>(work: () => Promise<T>): Promise<T> { return this.serial(work) }

  board(): BoardView {
    this.scheduleRunUsage()
    const view = this.store.board(this.pending.list())
    return view.work ? { ...view, work: view.work.map(item => this.withRetryStatus(item)) } : view
  }

  /** The background "needs you" projection the panel-less watcher polls. */
  attention(): AttentionView {
    const view = { pending: this.pending.list(), work: this.store.attentionWork() }
    return { items: attentionItems(this.store.cards, view, this.proposalViews(), this.locale) }
  }

  /** Self-update bookkeeping for the settings panel. */
  updateStatus(): UpdateStatus | undefined { return this.store.updateStatus }
  checkUpdates(): Promise<UpdateStatus> { return this.updates.checkNow() }

  /** What the panel shows about this install: where dot runs from and the newest kept pre-upgrade backup. */
  selfStatus(): { readonly mode: 'linked' | 'installed' | 'unknown'; readonly root: string | null; readonly lastBackup?: SelfBackup } {
    const self = this.options.selfInstall
    return {
      mode: self?.mode ?? 'unknown',
      root: self?.root ?? null,
      ...(this.store.selfBackup !== undefined ? { lastBackup: this.store.selfBackup } : {}),
    }
  }

  private startedWorktreeCleanup = false

  /**
   * Let reminders come due. Called once dot's preset is registered: a reminder
   * that fires earlier could not reopen dot's session and would take it for lost.
   */
  startReminders(): void {
    if (this.closing) return
    this.reminders.start()
    this.updates.start()
    this.startSettlingRetries()
    void this.resolveSelfUpgrade().catch(error => this.options.log?.(`dsh-dot: self-upgrade marker check failed: ${messageOf(error)}`))
    void this.reconcile().catch(error => this.options.log?.(`dsh-dot: reconciliation failed: ${messageOf(error)}`))
    if (!this.startedWorktreeCleanup) {
      this.startedWorktreeCleanup = true
      void this.track(() => this.cleanStartupWorktrees()).catch(error => this.options.log?.(`dsh-dot: startup worktree cleanup failed: ${messageOf(error)}`))
    }
  }

  private async cleanStartupWorktrees(): Promise<void> {
    const book = this.store.work
    const git: GitRunner = (args, cwd, opts) => this.git()(args, cwd, { ...opts, timeoutMs: 5000 })
    for (const change of book.listChanges()) {
      if (this.closing || this.resetting || book.recoveryError) return
      const isolation = change.isolation
      if (!isolation) continue
      const mergedInto = isolation.state === 'merged' && change.closeout ? isolation.mergedInto : undefined
      const cancelled = isolation.state === 'active' && change.control === 'cancelled' && !change.closeout && !isolation.commitSha
      const commitSha = mergedInto ? isolation.commitSha : cancelled ? isolation.baseSha : undefined
      if (!commitSha) continue
      const canRemove = () => {
        if (this.closing || this.resetting || book.recoveryError) return false
        const current = book.change(change.id)
        const currentIsolation = current?.isolation
        if (!current || !currentIsolation || current.control !== change.control || current.closeout?.at !== change.closeout?.at ||
          currentIsolation.state !== isolation.state || currentIsolation.branch !== isolation.branch || currentIsolation.worktree !== isolation.worktree ||
          currentIsolation.repoRoot !== isolation.repoRoot || currentIsolation.baseSha !== isolation.baseSha ||
          currentIsolation.commitSha !== isolation.commitSha || currentIsolation.mergedInto !== isolation.mergedInto) return false
        const runs = book.listRuns()
        const own = runs.filter(run => run.changeId === change.id)
        if (!changeIsTerminal(change, own) || own.some(run => run.closeReason === 'force-released' || this.host.isRunning(run.sessionId ?? run.requestedSessionId))) return false
        const usesWorktree = (dir: string) => dir !== '' && (
          isSameOrChildPath(isolation.worktree, dir) || relativePhysicalPath(isolation.worktree, dir) !== undefined
        )
        if (runs.some(run => !runIsTerminal(run) && usesWorktree(run.cwd))) return false
        return !book.listChanges().some(other => other.id !== change.id && (
          usesWorktree(other.cwd) || (other.isolation && (
            usesWorktree(other.isolation.worktree) || usesWorktree(other.isolation.repoRoot)
          ))
        ))
      }
      if (!canRemove()) continue
      await removeSettledTaskWorktree({
        homeDir: this.options.homeDir, ...isolation, commitSha, mergedInto,
      }, git, canRemove)
    }
  }

  /**
   * A self-upgrade that built under the previous process left a marker; hashing
   * the bundle running now says whether the restart actually picked it up. The
   * marker clears either way — the backup row stays for the restore hint.
   * Only the marker captured at construction may be consumed: a later
   * deploySelfBuild on this still-running process must not look like a restart.
   */
  private async resolveSelfUpgrade(): Promise<void> {
    const marker = this.startupSelfUpgrade
    if (!marker || this.closing) return
    // A marker this instance just wrote is a different object; leave it for the next process.
    if (this.store.selfUpgrade !== marker) return
    const dot = this.store.dotSessionId
    // Clearing before the session exists would drop the only notice of this upgrade.
    if (!dot) return
    try {
      const hash = this.options.selfInstall ? libHashOf(this.options.selfInstall.root) : undefined
      const text = hash !== undefined && hash === marker.libHash
        ? `Self-upgrade to ${marker.commitSha} is running; the previous lib is kept at ${join(marker.backupDir, 'lib')}.`
        : `Self-upgrade to ${marker.commitSha} was deployed, but the running build does not match it${hash === undefined ? ' (the bundle could not be read)' : ''}; the previous lib is kept at ${join(marker.backupDir, 'lib')}.`
      this.notify({ sessionId: dot, kind: 'turn-end', text, at: this.now() })
    } finally {
      if (this.store.selfUpgrade === marker) {
        await this.store.setSelfUpgrade(undefined).catch(error => this.options.log?.(`dsh-dot: self-upgrade marker was not cleared: ${messageOf(error)}`))
      }
    }
  }

  private canIdleCheck(): boolean {
    const dot = this.store.dotSessionId
    // Only waking notices gate the patrol; held items ride its delivery.
    return !this.closing && this.store.settings.idleCheckMinutes > 0 && !!dot && !this.host.isRunning(dot) && !this.lifecycle.retryStatus(dot) && this.batcher.waking === 0
  }
  private armIdleCheck(): void {
    if (this.canIdleCheck()) {
      this.idleSince ??= this.now()
      this.idleChecker.arm(this.store.settings.idleCheckMinutes, Math.max(0, this.now() - this.idleSince))
    } else this.idleChecker.cancel()
    this.armFakeRunningTimer()
  }

  private cancelFakeRunningTimer(): void {
    if (this.fakeRunningTimer !== undefined) this.timer.clear(this.fakeRunningTimer)
    this.fakeRunningTimer = undefined
    this.fakeRunningTimerAt = undefined
  }

  private armFakeRunningTimer(): void {
    this.pruneFakeRunningReports()
    if (!this.canIdleCheck()) {
      this.cancelFakeRunningTimer()
      return
    }
    const now = this.now()
    const due = this.lifecycle.nextFakeRunningDueAt(now, this.fakeRunningReports)
    if (due === undefined) {
      this.cancelFakeRunningTimer()
      return
    }
    let target = due
    if (this.lastFakeCheckAt !== undefined && now - this.lastFakeCheckAt < 60_000) {
      target = Math.max(target, this.lastFakeCheckAt + 60_000)
    }
    target = Math.max(target, now)
    if (this.fakeRunningTimer !== undefined && this.fakeRunningTimerAt !== undefined && this.fakeRunningTimerAt <= target) return
    this.cancelFakeRunningTimer()
    this.fakeRunningTimerAt = target
    this.fakeRunningTimer = this.timer.set(() => {
      this.fakeRunningTimer = undefined
      this.fakeRunningTimerAt = undefined
      if (this.canIdleCheck()) {
        this.lastFakeCheckAt = this.now()
        void this.idleChecker.runFakeRunningOnly()
      }
    }, Math.max(0, target - now))
  }

  private pruneFakeRunningReports(): void {
    const active = new Set(this.store.work.occupying().filter(run => run.phase === 'active').map(run => run.id))
    for (const runId of [...this.fakeRunningReports.keys()]) {
      if (!active.has(runId)) this.fakeRunningReports.delete(runId)
    }
  }

  /**
   * Provider caches die long before the 2h idle rollover, so a dot waiting on
   * running tasks pings its own session prefix to keep the cache warm. Every
   * finished turn re-arms from scratch; each tick re-checks the conditions.
   */
  private hasLiveRunningTask(): boolean {
    if (this.lifecycle.activeQuietWaitSessionIds().length > 0) return true
    if (this.store.work.occupying().some(run => run.phase === 'active')) return true
    return this.store.list().some(task => task.status === 'running' && this.host.isRunning(task.sessionId))
  }

  private armKeepalive(dot: string, replied: boolean): void {
    this.cancelKeepalive()
    if (this.closing || !replied || this.host.isRunning(dot)) return
    if (!this.hasLiveRunningTask()) return
    if (!this.host.sessionModel?.(dot)) return
    const armed: NonNullable<DotService['keepalive']> = { sessionId: dot, pings: 0, lastAt: this.now() }
    this.keepalive = armed
    this.scheduleKeepalive(armed)
  }

  private cancelKeepalive(): void {
    if (this.keepalive?.handle !== undefined) this.timer.clear(this.keepalive.handle)
    this.keepalive = undefined
  }

  /**
   * Arm the next ping from the TTL in force right now — a settings change can
   * move it without touching the stretch's ping count. A 0 TTL leaves the
   * record standing so turning it back on resumes the stretch.
   */
  private scheduleKeepalive(armed: NonNullable<DotService['keepalive']>): void {
    if (armed.handle !== undefined) this.timer.clear(armed.handle)
    armed.handle = undefined
    if (this.keepalive !== armed) return
    const model = this.host.sessionModel?.(armed.sessionId)
    const intervalMs = model ? keepaliveIntervalMs(cacheTtlMinutes(this.store.settings, model.provider, model.model)) : undefined
    if (intervalMs === undefined) return
    armed.handle = this.timer.set(() => { armed.handle = undefined; this.keepaliveTick(armed) }, Math.max(0, armed.lastAt + intervalMs - this.now()))
  }

  private keepaliveTick(armed: NonNullable<DotService['keepalive']>): void {
    if (this.keepalive !== armed) return
    void this.serial(async (): Promise<boolean> => {
      if (this.keepalive !== armed) return false
      const sessionHolds = this.store.dotSessionId === armed.sessionId && this.store.segment?.sessionId === armed.sessionId
        && !this.host.isRunning(armed.sessionId)
      if (!sessionHolds) { this.cancelKeepalive(); return false }
      const liveWork = this.hasLiveRunningTask()
      if (!liveWork && armed.pings < KEEPALIVE_MAX_PINGS) { this.cancelKeepalive(); return false }
      const model = this.host.sessionModel?.(armed.sessionId)
      const intervalMs = model ? keepaliveIntervalMs(cacheTtlMinutes(this.store.settings, model.provider, model.model)) : undefined
      // A TTL turned off mid-stretch pauses the pings; the record survives.
      if (intervalMs === undefined) return false
      if (armed.pings >= KEEPALIVE_MAX_PINGS) {
        // Active work outlives one cache stretch without paying a rollover or
        // another ping. Keep one quiet check armed so settling work can still
        // reach the ordinary idle-expired handoff.
        if (liveWork) {
          armed.lastAt = this.now()
          this.scheduleKeepalive(armed)
          return false
        }
        this.cancelKeepalive()
        const view = await this.host.dotContext(armed.sessionId)
        // The cache is still warm: the handoff note rides it into the new segment.
        // The rollover itself runs off-lane once this callback resolves.
        if (this.store.segment?.sessionId === armed.sessionId && !this.host.isRunning(armed.sessionId) && (view.usedTokens ?? 0) >= IDLE_MIN_TOKENS) return true
        return false
      }
      let usage: DotContextUsage | undefined
      await this.host.ping(armed.sessionId, seen => { usage = addUsage(usage, seen) })
      if (usage) await this.store.addUsageCarry(usage)
      armed.lastAt = this.now()
      this.lastKeepaliveAt = { sessionId: armed.sessionId, at: armed.lastAt }
      armed.pings += 1
      this.emit({ event: DOT_TRACE.keepalivePing, message: 'Kept the prompt cache warm.', sessionId: armed.sessionId, data: { pings: armed.pings } })
      this.scheduleKeepalive(armed)
      return false
    }).then(async rolloverDue => {
      if (!rolloverDue) return
      const next = await this.rolloverOffLane(armed.sessionId, 'idle-expired')
      if (next !== armed.sessionId) {
        this.emit({ event: DOT_TRACE.keepaliveRollover, message: 'The warm idle segment was left for a fresh one.', sessionId: armed.sessionId })
      }
    }).catch(error => {
      this.options.log?.(`dsh-dot: cache keepalive failed: ${messageOf(error)}`)
      this.emit({ event: DOT_TRACE.keepaliveFailed, level: 'warn', message: 'A cache keepalive ping failed.', sessionId: armed.sessionId })
      if (this.keepalive === armed) this.cancelKeepalive()
    })
  }
  /** Bounded automatic retries for closeout runs whose stop proof stayed unknown. */
  private startSettlingRetries(): void {
    if (this.settlingTimer !== undefined) return
    this.settlingTimer = setInterval(() => { void this.settlingRetryTick() }, 30_000)
    this.settlingTimer.unref?.()
  }

  private async settlingRetryTick(): Promise<void> {
    if (this.settlingTickRunning || this.closing || this.resetting) return
    this.settlingTickRunning = true
    try {
      const delays = [30_000, 60_000, 120_000, 240_000, 480_000, 600_000]
      const now = this.now()
      for (const run of this.store.work.occupying()) {
        if (run.phase !== 'settling' || !run.closeIntent) continue
        if (now - run.updatedAt < 30_000) continue
        let retry = this.settlingRetries.get(run.id)
        if (!retry) {
          retry = { attempts: 0, nextAt: now }
          this.settlingRetries.set(run.id, retry)
        }
        if (retry.nextAt > now) continue
        try {
          const res = await this.track(async () => {
            const result = await reconcileRun(this.store.work, this.runHost(), run.id, this.now())
            const settled = this.store.work.run(run.id)
            if ((settled?.phase === 'completed' || settled?.phase === 'failed' || settled?.phase === 'stopped') && run.phase === 'settling') await this.captureRunReport(run.id)
            return result
          })
        } catch (error) {
          this.options.log?.(`dsh-dot: settling run ${run.id} retry failed: ${messageOf(error)}`)
        }
        const current = this.store.work.run(run.id)
        if (!current || runIsTerminal(current)) {
          this.settlingRetries.delete(run.id)
        } else {
          retry.attempts += 1
          retry.nextAt = this.now() + delays[Math.min(retry.attempts - 1, delays.length - 1)]!
        }
      }
      for (const id of [...this.settlingRetries.keys()]) {
        const run = this.store.work.run(id)
        if (!run || runIsTerminal(run) || run.phase !== 'settling' || !run.closeIntent) this.settlingRetries.delete(id)
      }
    } finally {
      this.settlingTickRunning = false
    }
  }

  reconcile(): Promise<void> { return this.track(() => this.reconcileNow()) }

  private async reconcileNow(): Promise<void> {
    // A restart otherwise keeps showing watches the human already archived.
    await this.syncWatched().catch(error => this.options.log?.(`dsh-dot: watched sessions were not reconciled: ${messageOf(error)}`))
    // Pending requests do not survive a restart, so a keep-alive approval card
    // left behind by one can never be answered again; expire it up front.
    const live = new Set(this.pending.list().map(row => row.id))
    for (const card of this.store.cards) {
      if (card.keepAlive !== true || card.answer || card.expired) continue
      if (card.proposalId !== undefined && this.store.proposal(card.proposalId)?.status === 'pending') continue
      if (card.proposalId === undefined && card.approvalId !== undefined && live.has(card.approvalId)) continue
      await this.store.expireCard(card.id).catch(error => this.options.log?.(`dsh-dot: stale approval card expiry was not saved: ${messageOf(error)}`))
    }
    for (const task of this.store.list()) {
      if (task.status === 'running' && !this.host.isRunning(task.sessionId)) {
        await this.store.apply({ type: 'status', sessionId: task.sessionId, status: 'idle', at: this.now() }, this.pending.list())
      }
    }
    for (const run of this.store.work.occupying()) {
      if (this.closing) return
      try {
        const res = await reconcileRun(this.store.work, this.runHost(), run.id, this.now(), { startup: true })
      } catch (error) {
        this.options.log?.(`dsh-dot: run ${run.id} was not reconciled: ${messageOf(error)}`)
      }
      const current = this.store.work.run(run.id)
      if (current?.creation === 'confirmed' && current.sessionId && current.sessionId === current.requestedSessionId && !this.store.tracks(current.sessionId)) {
        await this.rememberRun(current.id)
      }
    }
    this.backfillManagedRetryHealth()
    if (this.canIdleCheck()) this.idleChecker.run()
    await this.serial(async () => {
      if (this.store.dotSessionId) await this.recoverNoticeReads(this.store.dotSessionId).catch(error => this.options.log?.(`dsh-dot: notice read recovery failed: ${messageOf(error)}`))
      this.recoverDecisionWakes()
      this.recoverInbox()
    })
    this.armIdleCheck()
    // Runs that terminalized before this start still have their sessions'
    // events around, so one capture pass backfills their cost up front.
    await this.captureRunUsage()
  }

  /** The human removed a reminder in the board. */
  removeSchedule(id: string): Promise<boolean> { return this.track(() => this.reminders.remove(id)) }

  // ---- run usage: cost recorded after a run settles ---------------------

  private usageHandle: unknown
  private usagePass: Promise<void> | undefined
  private usageWanted = false
  private usageSeenRevision = -1
  /** Runs that failed to read during the current drain; cleared when it ends. */
  private readonly usageFailed = new Set<string>()
  /** Set while a factory reset wipes the book: no pass may start or commit. */
  private usageStopped = false

  /**
   * Debounced capture re-armed whenever the work revision moved since the last
   * board read. Usage is metadata and does not move the revision, so no extra
   * pass is scheduled by a capture itself.
   */
  private scheduleRunUsage(): void {
    if (this.closing || this.usageStopped || this.usageSeenRevision === this.store.work.revision) return
    this.usageSeenRevision = this.store.work.revision
    if (this.usageHandle !== undefined) this.timer.clear(this.usageHandle)
    this.usageHandle = this.timer.set(() => {
      this.usageHandle = undefined
      void this.captureRunUsage()
    }, 2000)
  }

  /** At most one pass at a time; another request during it queues one follow-up. */
  private captureRunUsage(): Promise<void> {
    if (this.usageStopped || this.closing) return Promise.resolve()
    if (this.usagePass) {
      this.usageWanted = true
      return this.usagePass
    }
    this.usageWanted = false
    const pass = this.captureRunUsageNow()
      .catch(error => this.options.log?.(`dsh-dot: run usage capture failed: ${messageOf(error)}`))
      .finally(() => {
        this.usagePass = undefined
        if (this.usageWanted && !this.closing) void this.captureRunUsage()
      })
    this.usagePass = pass
    return pass
  }

  /**
   * Backfill bounded per pass: terminal runs whose session still exists and
   * whose usage was never committed. A read or write failure skips the run so
   * the next pass retries it.
   */
  private async captureRunUsageNow(): Promise<void> {
    const candidates = this.store.work.listRuns()
      .filter(run => runIsTerminal(run) && run.sessionId !== undefined && run.usage === undefined && !this.usageFailed.has(run.id))
      .slice(0, 20)
    let recorded = 0
    for (const run of candidates) {
      if (this.closing || this.usageStopped) return
      if (await this.captureRunUsageFor(run.id)) recorded += 1
      else this.usageFailed.add(run.id)
    }
    // Usage does not move the work revision, so the panel needs the store's
    // change signal (the same one other writes use) to fetch the new numbers.
    if (recorded > 0) this.store.workChanged()
    // A full batch means the backlog continues: chain a follow-up pass through
    // the shared usageWanted slot. Runs that already failed in this drain are
    // skipped so one unreadable session cannot loop the chain; a non-full
    // pass ends the drain and they become eligible again on the next trigger.
    if (candidates.length === 20) this.usageWanted = true
    else this.usageFailed.clear()
  }

  /** Read one terminal run's session events and persist its cost. Returns true when usage is now recorded. */
  private async captureRunUsageFor(runId: string): Promise<boolean> {
    const run = this.store.work.run(runId)
    const sessionId = run?.sessionId
    if (!run || !runIsTerminal(run) || run.usage !== undefined || sessionId === undefined) return run?.usage !== undefined
    try {
      const events = await this.host.readEvents(sessionId)
      let firstAt: number | undefined
      let lastAt: number | undefined
      for (const event of events) {
        if (typeof event.time !== 'number') continue
        firstAt ??= event.time
        lastAt = event.time
      }
      const wallMs = Math.max(0, firstAt !== undefined && lastAt !== undefined ? lastAt - firstAt : run.updatedAt - run.createdAt)
      const recorded = await this.store.work.recordRunUsage(run.id, usageFromEvents(events) ?? ZERO_USAGE, wallMs)
      return !('code' in recorded)
    } catch (error) {
      this.options.log?.(`dsh-dot: usage for run ${run.id} was not captured: ${messageOf(error)}`)
      return false
    }
  }

  // ---- tool operations -------------------------------------------------

  overview(signal: AbortSignal, limit = 30): Promise<string> { return this.track(() => this.overviewNow(signal, limit)) }

  private async overviewNow(signal: AbortSignal, limit: number): Promise<string> {
    const watchedAt = this.watchCandidates()
    const listed = await this.host.listSessions(signal)
    await this.retireWatched(listed, watchedAt)
    const rows = listed
      .filter(row => !row.subagent && !row.blank && !this.isDot(row.sessionId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const shown = rows.filter(row => !row.archived).slice(0, limit)
    const titles = await this.host.titles(shown.map(row => row.sessionId), signal).catch(() => new Map<string, string>())
    const lines = [ledgerSummary(this.store.list(), this.pending.list(), this.now(), this.store.workLedger()), '', '[all sessions, newest first]']
    for (const row of shown) {
      const tracked = this.store.tracks(row.sessionId) ? ' · tracked' : ''
      lines.push(`- ${row.sessionId} ${row.running ? 'RUNNING' : 'idle'} "${titles.get(row.sessionId) ?? '(untitled)'}" cwd=${row.cwd ?? '?'}${tracked}`)
    }
    const hidden = rows.length - shown.length
    if (hidden > 0) lines.push(`(${hidden} more archived or older session(s) not shown)`)
    this.assertOpen()
    await this.store.markAllSeen()
    return lines.join('\n')
  }

  /**
   * dot's own workspace: the directory its sessions live in, registered with
   * the host so the human sees it in the sidebar and work that belongs to no
   * project has a place. The host reuses the record of a directory it already
   * knows, so this is asked again on every use and survives a removed record.
   */
  async homeWorkspace(): Promise<WorkspaceRow> {
    await mkdir(this.options.homeDir, { recursive: true })
    return this.host.createWorkspace(this.options.homeDir, HOME_TITLE)
  }

  async listWorkspaces(): Promise<string> {
    const home = await this.homeWorkspace().catch(error => { this.options.log?.(`dsh-dot: dot's own workspace is unavailable: ${messageOf(error)}`); return undefined })
    const rows = this.host.listWorkspaces()
    if (rows.length === 0) return 'No workspaces yet. Create one with dot_workspace (action=create).'
    return rows.map(row => `- ${row.id} "${row.title}" ${row.path} (${row.sessionCount} session(s))${row.id === home?.id ? ' · your own workspace' : ''}`).join('\n')
  }

  /** The models a task may run on, for dot to choose from. */
  async listModels(query: TaskModelQuery = {}): Promise<string> {
    try {
      return formatTaskModels(this.store.settings.taskModels, await this.catalog(), query)
    } catch (error) {
      if (error instanceof ArenaQueryError) throw new DotError('dot/invalid-model-query', error.message)
      throw error
    }
  }

  private async catalog(): Promise<TaskModelCatalog> {
    try { return await this.host.listModels() } catch (error) {
      throw new DotError('dot/models-unavailable', `the host's model list could not be read: ${messageOf(error)}`)
    }
  }

  /** The model to select for a new task; undefined keeps the host default. The human's list is checked in code, not left to dot. */
  private async taskModel(requested?: string): Promise<ModelChoice | undefined> {
    const rule = this.store.settings.taskModels
    if (!requested?.trim() && rule.mode === 'all') return undefined
    try { return pickTaskModel(rule, await this.catalog(), requested) } catch (error) {
      if (error instanceof TaskModelError) throw new DotError(error.code, error.message)
      throw error
    }
  }

  private async taskPresetCatalog(): Promise<TaskPresetCatalog> {
    try { return await this.host.listPresets() } catch (error) {
      throw new DotError('dot/presets-unavailable', `the host's preset list could not be read: ${messageOf(error)}. Cannot safely select a task preset.`)
    }
  }

  private taskPreset(catalog: TaskPresetCatalog, requested?: string): TaskPresetChoice {
    try { return pickTaskPreset(catalog, requested, this.store.settings.defaultTaskPreset) } catch (error) {
      if (error instanceof TaskPresetError) throw new DotError(error.code, error.message)
      throw error
    }
  }

  createWorkspace(path: string, title?: string): Promise<string> { return this.track(() => this.createWorkspaceNow(path, title)) }

  private async createWorkspaceNow(path: string, title?: string): Promise<string> {
    if (!path.trim()) throw new DotError('dot/invalid', 'path must be a non-empty absolute directory')
    await mkdir(path, { recursive: true })
    const row = await this.host.createWorkspace(path, title?.trim() || undefined)
    return `Workspace ${row.id} "${row.title}" at ${row.path}`
  }

  manageTask(args: Record<string, unknown>): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : ''
    if (action === 'presets') return this.track(async () => {
      const catalog = await this.taskPresetCatalog()
      const presets = usablePresets(catalog)
      return JSON.stringify({ presets, default: presets.length ? this.taskPreset(catalog).id : undefined })
    })
    const awaitsHost = ['create', 'finish', 'cancel', 'supplement', 'dispatch', 'check', 'closeout', 'reject', 'merge'].includes(action)
    const origin = this.currentTurnOrigin()
    const work = awaitsHost
      ? this.manageWorkAction(args, { origin })
      : this.serial(() => this.manageWorkAction(args, { origin }))
    // Settling runs earn their token/wall cost whether or not the panel is open.
    return work.finally(() => this.scheduleRunUsage())
  }

  private async manageWorkAction(args: Record<string, unknown>, internal?: { readonly origin?: RunOrigin }): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : ''
    const changeId = typeof args.task_id === 'string' ? args.task_id : ''
    if (action === 'list') {
      const rows = this.store.work.listChanges()
      return rows.length ? rows.map(change => {
        const view = this.store.work.workView(change.id)
        return `${change.id} ${(view?.status ?? 'waiting').toUpperCase()} P${change.priority} ${change.cwd} "${change.title}"`
      }).join('\n') : 'No tasks.'
    }
    if (action === 'dispatch' || action === 'check') {
      // Resolve task_id or run_id before applying pinned defaults so a continued
      // reservation and a preflight see the same recipe access, preset and model.
      const role = typeof args.role === 'string' ? args.role as RunKind : undefined
      const requestedRunId = typeof args.run_id === 'string' ? args.run_id : ''
      const namedRun = requestedRunId ? this.store.work.run(requestedRunId) : undefined
      const dispatchChange = changeId
        ? this.store.work.change(changeId)
        : namedRun ? this.store.work.change(namedRun.changeId) : undefined
      const pinnedRecipe = dispatchChange ? this.taggedRecipe(dispatchChange) : undefined
      const pinnedBody = pinnedRecipe && dispatchChange?.recipe ? recipeBodyAt(pinnedRecipe, dispatchChange.recipe.revision) : undefined
      const message = typeof args.instruction === 'string' ? args.instruction : typeof args.message === 'string' ? args.message : ''
      const instruction = pinnedBody?.notes ? `Recipe notes:\n${pinnedBody.notes}${message ? `\n\n${message}` : ''}` : message
      return this.startWorkSession({
        title: typeof args.title === 'string' ? args.title : 'task',
        instruction,
        startFromWorkOrder: pinnedBody !== undefined,
        ...(changeId ? { taskId: changeId } : {}),
        ...(typeof args.dir === 'string' ? { cwd: args.dir } : {}),
        ...(typeof args.workspace_id === 'string' ? { workspaceId: args.workspace_id } : {}),
        ...(typeof args.goal === 'string' ? { goal: args.goal } : {}),
        ...(typeof args.priority === 'number' && (args.priority === 1 || args.priority === 2 || args.priority === 3) ? { priority: args.priority } : {}),
        ...(role !== undefined ? { role } : {}),
        ...(typeof args.access === 'string' ? { access: args.access as RunAccess } : role !== 'review' && pinnedBody?.access !== undefined ? { access: pinnedBody.access } : {}),
        ...(typeof args.paths === 'string' ? { paths: args.paths } : Array.isArray(args.paths) ? { paths: JSON.stringify(args.paths) } : {}),
        ...(requestedRunId ? { runId: requestedRunId } : {}),
        ...(typeof args.expected_input_revision === 'number' ? { expectedInputRevision: args.expected_input_revision } : {}),
        ...(typeof args.model === 'string' ? { model: args.model } : pinnedBody?.model !== undefined ? { model: pinnedBody.model } : {}),
        ...(typeof args.preset === 'string' ? { preset: args.preset } : pinnedBody?.preset !== undefined ? { preset: pinnedBody.preset } : {}),
        ...(jsonArray(args.step_refs) ? { stepRefs: jsonArray(args.step_refs)!.map(String) } : {}),
        ...(internal?.origin ? { origin: internal.origin } : {}),
        checkOnly: action === 'check',
      })
    }
    if (action === 'create' || action === 'revise') return this.reviseOrCreate(args)
    if (action === 'supplement') return this.supplementFromTool(args)
    if (action === 'pause' || action === 'resume' || action === 'cancel') return this.controlFromTool(args)
    if (!changeId && action !== 'step') throw new DotError('dot/invalid', 'task_id is required')
    if (action === 'step') return this.stepFromTool(args)
    if (!changeId) throw new DotError('dot/invalid', 'task_id is required')
    if (action === 'merge') return this.dispatchTaskMerge(changeId, args, internal?.origin)
    if (action === 'closeout') return this.closeoutFromTool(args)
    if (action === 'read') return this.readWork(changeId, typeof args.input_ref === 'string' ? args.input_ref : undefined)
    if (action === 'link' || action === 'unlink') return this.linkFromTool(args, action === 'unlink')
    if (action === 'reject') {
      const reviewRunId = typeof args.review_run_id === 'string' ? args.review_run_id : ''
      const expectedInputRevision = typeof args.expected_input_revision === 'number' ? args.expected_input_revision : this.soleInputRevision(changeId)
      if (expectedInputRevision === undefined) throw new DotError('dot/invalid', 'reject requires expected_input_revision')
      const released = await this.rejectWork(changeId, reviewRunId, expectedInputRevision)
      if (!released.ok) throw new DotError('dot/invalid', released.message)
      return `rejected ${changeId}; review ${released.run.id} released`
    }
    if (action === 'finish') return this.finishFromTool(args)
    if (action === 'decide') return this.decideFromTool(args)
    throw new DotError('dot/invalid', `unknown task action ${action}`)
  }

  /** Agent-attributed delivery: the target sees dot as the sender, not the human. */
  send(sessionId: string, text: string): Promise<string> {
    return this.serial(() => {
      const recovery = this.store.work.recoveryError
      const task = this.store.task(sessionId)
      const run = this.store.work.sessionRun(sessionId)
      if (recovery || task?.origin === 'started' || run) {
        throw new DotError('dot/send-closed', recovery
          ? `dot_send is closed until work records recover: ${recovery}`
          : 'dot_send cannot continue a run session. Record a delivery on the run; nothing was relayed.')
      }
      return this.sendNow(sessionId, text)
    })
  }

  private async sendNow(sessionId: string, text: string): Promise<string> {
    this.assertTarget(sessionId)
    if (!text.trim()) throw new DotError('dot/invalid', 'message must be non-empty')
    this.abortQuietWait(sessionId, 'send', true)
    const delivered = text.trim()
    try {
      await this.host.relay(sessionId, this.store.dotSessionId ?? sessionId, delivered)
    } catch (error) {
      const code = error instanceof DotError ? error.code : 'dot/send-failed'
      this.emit({ event: DOT_TRACE.sessionSendRefused, level: 'warn', message: `Follow-up to ${sessionId} was not delivered.`, sessionId, data: { code } })
      throw error
    }
    this.emit({ event: DOT_TRACE.sessionSent, message: `Delivered a follow-up to ${sessionId}.`, sessionId })
    const lead = `Delivered to ${sessionId}.`
    return `${lead} ${ACCEPTED_DELIVERY_HINT}`
  }

  interrupt(sessionId: string): Promise<string> { return this.serial(() => this.interruptNow(sessionId)) }

  private async interruptNow(sessionId: string): Promise<string> {
    this.assertTarget(sessionId)
    this.abortQuietWait(sessionId, 'interrupt', true)
    await this.host.cancel(sessionId)
    return `Stopped the current turn of ${sessionId}; queued messages stay.`
  }

  /**
   * dot archives only the sessions it started itself. A session the human
   * opened stays the human's to archive, also when dot watches it.
   */
  archive(sessionId: string): Promise<string> { return this.serial(() => this.archiveNow(sessionId)) }

  private async archiveNow(sessionId: string): Promise<string> {
    this.assertTarget(sessionId)
    if (this.store.task(sessionId)?.origin !== 'started') {
      throw new DotError('dot/not-yours', `you did not start ${sessionId}, so you cannot archive it. Only the human archives sessions they opened; tell them so when they asked for it`)
    }
    const run = this.store.work.sessionRun(sessionId)
    if (run && run.phase !== 'completed' && run.phase !== 'failed' && run.phase !== 'stopped') {
      throw new DotError('dot/invalid', `${run.id} is ${run.phase}; archive it after it stops`)
    }
    await this.host.archive(sessionId)
    for (const view of this.pending.forSession(sessionId)) this.pending.answer(view.id, view.kind === 'approval' ? { kind: 'approval', allow: false } : { kind: 'question', answers: (view.questions ?? []).map(q => ({ id: q.id, selected: [] })) })
    await this.store.apply({ type: 'archived', sessionId, at: this.now() }, this.pending.list())
    return `Archived ${sessionId}.`
  }

  watch(sessionId: string, goal: string, title?: string): Promise<string> { return this.serial(() => this.watchNow(sessionId, goal, title)) }

  private async watchNow(sessionId: string, goal: string, title?: string): Promise<string> {
    this.assertTarget(sessionId)
    const cwd = (await this.host.cwdOf(sessionId)) ?? ''
    const task = await this.store.track({ sessionId, origin: 'watched', title: title ?? sessionId, goal, cwd, at: this.now() })
    return `Watching ${task.sessionId}.`
  }

  /**
   * The human dismissed a watch from the board. The host session stays as it is:
   * this does not archive it, and a session dot started is not a watch.
   */
  unwatch(sessionId: string): Promise<boolean> { return this.serial(() => this.unwatchNow(sessionId)) }

  private async unwatchNow(sessionId: string): Promise<boolean> {
    if (this.closing) return false
    const removed = await this.store.untrack(sessionId)
    if (removed) this.dropWatchNotices(sessionId)
    return removed
  }

  /** The host archived this session. A watched row stops looking idle; the host session is not archived again. */
  noteSessionArchived(sessionId: string): Promise<void> {
    const now = this.now()
    this.lifecycle.removeSession(sessionId, now)
    this.armIdleCheck()
    return this.retireWatch(sessionId)
  }

  /**
   * The host dropped a session from its live registry. Confirm against the
   * current list so an unload that leaves the session visible does not retire it.
   */
  noteSessionRemoved(sessionId: string): Promise<void> {
    const now = this.now()
    this.lifecycle.removeSession(sessionId, now)
    this.armIdleCheck()
    const task = this.store.task(sessionId)
    if (!task || task.origin !== 'watched' || task.status === 'archived') return Promise.resolve()
    return this.syncWatched()
  }

  /**
   * Mark watched sessions the host has archived or no longer lists. A failed
   * list leaves every watch as it was. Sessions dot started are not touched.
   */
  async syncWatched(signal?: AbortSignal): Promise<void> {
    if (this.resetting) return
    if (!this.watchedSync) {
      const run = this.syncWatchedNow().finally(() => {
        if (this.watchedSync === run) this.watchedSync = undefined
      })
      this.watchedSync = run
    }
    const shared = this.watchedSync
    if (!signal) return shared
    if (signal.aborted) return
    return new Promise((resolve, reject) => {
      const finish = () => { signal.removeEventListener('abort', finish); resolve() }
      signal.addEventListener('abort', finish)
      shared.then(finish, error => { signal.removeEventListener('abort', finish); reject(error) })
    })
  }

  private async syncWatchedNow(): Promise<void> {
    if (this.closing) return
    const watchedAt = this.watchCandidates()
    if (watchedAt.size === 0) return
    let rows: Awaited<ReturnType<DotHost['listSessions']>>
    try {
      rows = await this.host.listSessions(AbortSignal.timeout(15_000))
    } catch {
      return
    }
    await this.retireWatched(rows, watchedAt)
  }

  /** Watched rows still idle when a host list starts, keyed by updatedAt. */
  private watchCandidates(): Map<string, number> {
    return new Map(
      this.store.list()
        .filter(task => task.origin === 'watched' && task.status !== 'archived')
        .map(task => [task.sessionId, task.updatedAt]),
    )
  }

  private async retireWatched(rows: readonly { readonly sessionId: string; readonly archived: boolean }[], watchedAt: ReadonlyMap<string, number>): Promise<void> {
    if (this.closing) return
    const byId = new Map(rows.map(row => [row.sessionId, row]))
    const candidates: string[] = []
    for (const task of this.store.list()) {
      if (task.origin !== 'watched' || task.status === 'archived') continue
      // A watch created or rewritten while the list was in flight keeps its new state.
      if (watchedAt.get(task.sessionId) !== task.updatedAt) continue
      const row = byId.get(task.sessionId)
      if (row && !row.archived) continue
      candidates.push(task.sessionId)
    }
    if (candidates.length === 0) return
    let freshRows: Awaited<ReturnType<DotHost['listSessions']>>
    try {
      freshRows = await this.host.listSessions(AbortSignal.timeout(15_000), { fresh: true })
    } catch {
      return
    }
    const freshById = new Map(freshRows.map(row => [row.sessionId, row]))
    for (const sessionId of candidates) {
      const task = this.store.task(sessionId)
      if (!task || task.origin !== 'watched' || task.status === 'archived') continue
      if (watchedAt.get(sessionId) !== task.updatedAt) continue
      const row = freshById.get(sessionId)
      if (row && !row.archived) continue
      await this.retireWatch(sessionId)
    }
  }

  private retireWatch(sessionId: string): Promise<void> {
    if (this.closing) return Promise.resolve()
    const task = this.store.task(sessionId)
    if (!task || task.origin !== 'watched' || task.status === 'archived') return Promise.resolve()
    this.dropWatchNotices(sessionId)
    return this.store.apply({ type: 'archived', sessionId, at: this.now() }, this.pending.list()).then(() => undefined)
  }

  /** Queued turn-end and error notes for a watch that is no longer active. Approvals stay until they settle. */
  private dropWatchNotices(sessionId: string): void {
    this.batcher.dropWhere(item => item.sessionId === sessionId && item.requestId === undefined)
  }

  /** A ledger row that still receives turn, error, and tracked-scope relay events. */
  private liveTask(sessionId: string) {
    const task = this.store.task(sessionId)
    return task && task.status !== 'archived' ? task : undefined
  }

  read(sessionId: string, maxChars = 4000): Promise<string> { return this.track(() => this.readNow(sessionId, maxChars)) }

  private async readNow(sessionId: string, maxChars: number): Promise<string> {
    const reply = await this.host.latestReply(sessionId, Math.max(200, Math.min(maxChars, 20_000)))
    this.assertOpen()
    const watched = this.store.task(sessionId)
    if (watched?.origin === 'watched' && watched.status !== 'archived') {
      await this.syncWatched()
      this.assertOpen()
    }
    const task = this.store.task(sessionId)
    if (task) await this.store.markSeen(sessionId)
    const head = task ? `${task.status.toUpperCase()} "${task.title}" goal: ${task.goal}` : 'untracked session'
    // A run that settled earns its cost on its own line; capture it first when
    // no pass has reached it yet.
    let run = this.store.work.sessionRun(sessionId)
    if (run && runIsTerminal(run) && run.usage === undefined) {
      await this.captureRunUsageFor(run.id)
      run = this.store.work.run(run.id)
    }
    const cost = run?.usage
      ? `\nrun ${run.id} cost: ${formatTokens(totalUsage(run.usage))} tok${run.wallMs !== undefined ? ` · ${formatDuration(run.wallMs)}` : ''}`
      : ''
    return `${head}${cost}\n--- latest reply ---\n${reply ?? '(no reply yet)'}`
  }

  answer(id: string, answer: PendingAnswer): string {
    const view = this.pending.get(id)
    if (!view) {
      const settled = this.pending.settlement(id)
      if (settled) return `Already settled: ${id} for ${settled.sessionId} (${settled.reason}); no answer was applied. Stay silent unless another update needs the human.`
      throw new DotError('dot/unknown-request', `no known request ${id}; check the request id`)
    }
    // A model-generated tool call is not evidence of a human decision.
    if (view.kind === 'approval' && answer.kind === 'approval' && (view.humanRequired === true || this.rules.approvals === 'human')) throw new DotError('dot/human-required', `approval ${id} requires a direct human decision`)
    if (view.kind === 'approval' && answer.kind === 'approval' && answer.allow === true && view.truncated === true && !this.readApprovals.has(id)) {
      if (!this.store.approvalDetails.some(row => row.requestId === id)) {
        throw new DotError('dot/human-required', `approval ${id} was truncated and its full arguments are unavailable; relay it to the human for a direct decision`)
      }
      throw new DotError('dot/read-required', `approval ${id} was truncated; read it with ${TOOL.answerPending} action=read before allowing`)
    }
    if (view.kind === 'question' && this.rules.questions !== 'dot') throw new DotError('dot/human-required', `question ${id} requires a direct human answer in the original session`)
    // The human may switch to deny while dot is still judging a delivered request.
    const denied = view.kind === 'approval' && answer.kind === 'approval' && this.rules.approvals === 'deny'
    if (!this.pending.answer(id, denied ? { kind: 'approval', allow: false } : answer)) throw new DotError('dot/invalid-answer', answer.kind === 'question' ? 'answer every question id exactly once' : `request ${id} is a ${view.kind}`)
    this.emit({ event: DOT_TRACE.approvalSettled, message: `Settled ${view.kind} ${id}.`, sessionId: view.sessionId, data: { requestId: id, kind: view.kind } })
    return denied ? `Rejected ${id} for ${view.sessionId}: approvals=deny; no grant was applied.` : `Answered ${id} for ${view.sessionId}.`
  }

  /** A validated card answer settles only its bound, still-open approval. */
  private answerHumanApproval(id: string, allow: boolean): string {
    const view = this.pending.get(id)
    if (!view || view.kind !== 'approval') throw new DotError('dot/unknown-request', `approval ${id} is no longer pending`)
    if (allow && this.rules.approvals === 'deny') throw new DotError('dot/invalid', 'approvals=deny; no grant was applied')
    if (!this.pending.answer(id, { kind: 'approval', allow })) throw new DotError('dot/unknown-request', `approval ${id} is no longer pending`)
    return `Answered ${id} for ${view.sessionId}.`
  }

  private pruneApprovalDetails(): Promise<void> {
    const open = this.openApprovalIds()
    for (const id of [...this.readApprovals]) if (!open.has(id)) this.readApprovals.delete(id)
    const kept = this.store.approvalDetails.filter(row => open.has(row.requestId))
    return this.store.replaceApprovalDetails(kept)
  }

  scheduleAdd(input: ScheduleInput): Promise<string> { return this.track(() => this.scheduleAddNow(input)) }

  private async scheduleAddNow(input: ScheduleInput): Promise<string> {
    try {
      let recipeId: string | undefined
      if (input.recipe?.trim()) {
        const recipe = this.store.recipe(input.recipe.trim())
        if (!recipe) throw new ScheduleInputError(`unknown recipe ${input.recipe}; saved recipes: ${this.store.recipes.map(row => `${row.id} "${row.name}"`).join(', ') || 'none'}`)
        recipeId = recipe.id
      }
      const record = await this.reminders.add({ ...input, ...(recipeId ? { recipe: recipeId } : {}) })
      return `Reminder ${record.id} "${record.title}" set (${describeTiming(record.timing)}); it first comes due ${stamp(record.nextAt)}.`
    } catch (error) {
      if (error instanceof ScheduleInputError) throw new DotError('dot/invalid', error.message)
      throw error
    }
  }

  scheduleList(): string { return scheduleLines(this.store.schedules, id => this.store.recipe(id)?.name) }

  scheduleRemove(id: string): Promise<string> { return this.track(() => this.scheduleRemoveNow(id)) }

  private async scheduleRemoveNow(id: string): Promise<string> {
    const key = id.trim()
    if (!(await this.reminders.remove(key))) throw new DotError('dot/unknown-reminder', `no reminder ${key || '(empty id)'}; ${TOOL.schedule} (action=list) shows the ones that are set`)
    return `Removed reminder ${key}.`
  }

  /** Recipe ids whose change was created but whose dispatch has not finished; a second call refuses instead of stacking. */
  private readonly recipeStarting = new Set<string>()

  /**
   * Create + dispatch a recipe-tagged change through the same paths as
   * `dot_task action=create recipe=` followed by `action=dispatch`: identical
   * validation, scope reservation, baseline capture and outcome tagging.
   * Never stacks runs of one recipe: a non-terminal change refuses the call.
   * Only the in-flight check and the create hold the serial lane; dispatch
   * awaits the host outside it, exactly like manageTask's dispatch branch.
   */
  async runRecipe(ref: string, opts: { readonly origin: 'reminder' | 'human'; readonly note?: string; readonly reminderTitle?: string }): Promise<{ readonly ok: true; readonly changeId: string; readonly runId?: string } | { readonly ok: false; readonly reason: string }> {
    const recipe = this.store.recipe(ref)
    if (!recipe) return { ok: false as const, reason: `unknown recipe ${ref}` }
    const userRequest = opts.origin === 'reminder'
      ? `[reminder "${opts.reminderTitle ?? ''}"]${opts.note?.trim() ? ` ${opts.note.trim()}` : ''}`
      : `Run recipe "${recipe.name}" (started from the Tasks panel)`
    const started = await this.serial(async (): Promise<{ readonly ok: true; readonly change: ChangeRecord } | { readonly ok: false; readonly reason: string }> => {
      if (this.recipeStarting.has(recipe.id)) return { ok: false as const, reason: `a run of ${recipe.id} "${recipe.name}" is already starting` }
      const allRuns = this.store.work.listRuns()
      const inFlight = this.store.work.listChanges().find(change =>
        change.recipe?.id === recipe.id && !changeIsTerminal(change, allRuns.filter(run => run.changeId === change.id)))
      if (inFlight) return { ok: false as const, reason: `previous run of ${recipe.id} "${recipe.name}" still in flight: ${inFlight.id}` }
      this.recipeStarting.add(recipe.id)
      try {
        return { ok: true as const, change: (await this.createChangeFromTool({ action: 'create', recipe: recipe.id, user_request: userRequest })).change }
      } catch (error) {
        this.recipeStarting.delete(recipe.id)
        return { ok: false as const, reason: messageOf(error) }
      }
    })
    if (!started.ok) return started
    const change = started.change
    const cancelFresh = async (reason: string): Promise<{ readonly ok: false; readonly reason: string }> => {
      const cancelled = await this.cancelWorkChange(change.id).catch(() => undefined)
      const cancelledNote = cancelled && 'ok' in cancelled && cancelled.ok
        ? `fresh change ${change.id} was cancelled`
        : `fresh change ${change.id} could not be cancelled`
      return { ok: false as const, reason: `${cancelledNote} — ${reason}` }
    }
    const runOrigin: RunOrigin = opts.origin === 'reminder'
      ? { strength: 'explicit', source: 'schedule' }
      : DEFAULT_RUN_ORIGIN
    let dispatchText = ''
    try {
      dispatchText = await this.manageWorkAction(
        { action: 'dispatch', task_id: change.id, ...(opts.note?.trim() ? { message: opts.note.trim() } : {}) },
        { origin: runOrigin },
      )
    } catch (error) {
      return cancelFresh(messageOf(error))
    } finally {
      this.recipeStarting.delete(recipe.id)
    }
    // The dispatch branch reports a refused launch (e.g. the host denied the
    // run's permission) as a "reserved …; not started: …" text, not a throw:
    // no run past `reserved` means the dispatch is a refusal, not a success.
    const run = this.store.work.listRuns().filter(row => row.changeId === change.id).at(-1)
    if (!run || run.phase === 'reserved') {
      return cancelFresh(dispatchText || `no run of ${change.id} was launched`)
    }
    return { ok: true as const, changeId: change.id, runId: run.id }
  }

  /** A recipe-bound reminder fires here: direct dispatch plus a non-waking notice. */
  private async recipeReminderRun(record: import('./contracts.ts').ScheduleRecord): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string }> {
    if (!record.recipe) return { ok: false as const, reason: 'no recipe bound' }
    const result = await this.runRecipe(record.recipe, { origin: 'reminder', note: record.prompt, reminderTitle: record.title })
    if (!result.ok) return { ok: false as const, reason: result.reason }
    const run = result.runId ? this.store.work.run(result.runId) : undefined
    const sessionId = run?.sessionId ?? run?.requestedSessionId ?? ''
    const text = `Reminder "${record.title}" started recipe task ${result.changeId}${result.runId ? ` (run ${result.runId})` : ''}`
    this.batcher.hold({
      sessionId, kind: 'recipe-run', text, at: this.now(), changeId: result.changeId,
      display: { kind: 'recipe-run', sessionId, summary: text },
    })
    return { ok: true as const, text }
  }

  /** Recipes as the Tasks panel's Recipes filter renders them. */
  recipeBoard(): readonly import('./contracts.ts').RecipeBoardRow[] {
    return this.store.recipes.map(recipe => {
      const live = this.liveRecipeChanges(recipe.id)
      return {
        id: recipe.id, name: recipe.name, revision: recipe.revision, updatedAt: recipe.updatedAt,
        stats: recipeRevisionStats(recipe, live),
        inFlight: live.filter(row => !row.terminal).map(row => ({
          changeId: row.changeId, title: row.title,
          status: this.store.work.workView(row.changeId)?.status ?? 'waiting',
        })),
        reminders: this.store.schedules
          .filter(row => row.recipe === recipe.id && !onceDelivered(row))
          .map(row => ({ id: row.id, title: row.title, nextAt: row.nextAt })),
        ...(this.recipeProposalView(recipe) ? { proposal: this.recipeProposalView(recipe) } : {}),
      }
    })
  }

  private pendingRecipeProposal(recipeId: string): Proposal | undefined {
    return this.store.pendingProposalWhere(row => row.target.kind === 'recipe' && row.target.recipeId === recipeId)
  }

  private recipeProposalPatch(proposal: Proposal): RecipeProposalPatch | undefined {
    if (typeof proposal.after !== 'object' || proposal.after === null) return undefined
    return proposal.after as RecipeProposalPatch
  }

  private recipeProposalTargetRevision(proposal: Proposal): number | undefined {
    if (typeof proposal.after !== 'object' || proposal.after === null) return undefined
    const revision = (proposal.after as { targetRevision?: unknown }).targetRevision
    return typeof revision === 'number' && Number.isInteger(revision) && revision > 0 ? revision : undefined
  }

  /** The pending proposal as the Recipes view renders it, with the base body for the revise diff. */
  private recipeProposalView(recipe: RecipeRecord, proposal = this.pendingRecipeProposal(recipe.id)): RecipeProposalView | undefined {
    if (!proposal || proposal.target.kind !== 'recipe') return undefined
    const target = proposal.target
    const version = target.baseRevision === recipe.revision ? recipe : recipeVersionAt(recipe, target.baseRevision)
    const targetRevision = this.recipeProposalTargetRevision(proposal)
    const patch = this.recipeProposalPatch(proposal)
    return {
      id: proposal.id, kind: target.action, origin: proposal.source === 'detector' ? 'detector' : 'reflection',
      baseRevision: target.baseRevision,
      ...(target.action === 'restore' && targetRevision !== undefined ? { targetRevision } : {}),
      ...(target.action === 'revise' && patch ? { patch } : {}),
      ...(version ? { base: {
        goal: version.goal,
        ...(version.notes !== undefined ? { notes: version.notes } : {}),
        requirementsFromGoal: requirementsFollowGoal(version),
        requirements: version.requirements ?? [],
        constraints: version.constraints ?? [],
      } } : {}),
      reason: proposal.reason, createdAt: proposal.createdAt,
    }
  }

  proposalViews(includeRecipeHistory = false): readonly ProposalView[] {
    const proposals = this.store.proposals.filter(row => row.status === 'pending' || isSelfAppliedSetting(row)
      || (includeRecipeHistory && row.target.kind === 'recipe' && row.source === 'reflection' && (row.status === 'approved' || row.status === 'declined')))
    return proposals.map(proposal => {
      const target = proposal.target
      const row = {
        ...proposal,
        ...(this.selfSettings.canUndo(proposal) ? { undoable: true as const } : {}),
        ...(this.installingProposals.has(proposal.id) ? { installing: true as const } : {}),
      }
      if (target.kind !== 'recipe') return row
      const recipe = this.store.recipes.find(item => item.id === target.recipeId)
      return {
        ...row,
        recipeName: recipe?.name ?? target.recipeId,
        ...(recipe ? { recipe: this.recipeProposalView(recipe, proposal) } : {}),
      }
    })
  }

  // ---- task recipes: saved, versioned work orders -----------------------

  async manageRecipe(args: Record<string, unknown>): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : ''
    if (action === 'decide') {
      if (typeof args.proposal_id !== 'string' || !args.proposal_id.trim() || typeof args.allow !== 'boolean') {
        throw new DotError('dot/invalid', 'decide requires proposal_id and a boolean allow')
      }
      return this.decideProposal(args.proposal_id.trim(), args.allow, 'dot')
    }
    return this.track(async () => {
      if (action === 'read' || action === 'list') await this.captureRunUsage()
      return this.serial(() => this.manageRecipeAction(args))
    })
  }

  private async manageRecipeAction(args: Record<string, unknown>): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : ''
    if (action === 'list') return this.recipeListText()
    if (action === 'save') return this.recipeSave(args)
    if (action === 'read' || action === 'revise' || action === 'restore' || action === 'remove') {
      const recipe = this.requireRecipe(typeof args.recipe === 'string' ? args.recipe : '')
      if (action === 'read') return this.recipeReadText(recipe)
      if (action === 'remove') {
        await this.store.deleteRecipe(recipe.id)
        return `Removed recipe ${recipe.id} "${recipe.name}".`
      }
      return action === 'revise' ? this.recipeRevise(recipe, args) : this.recipeRestore(recipe, args)
    }
    throw new DotError('dot/invalid', `unknown recipe action ${action}`)
  }

  private requireRecipe(ref: string): RecipeRecord {
    const recipe = ref ? this.store.recipe(ref) : undefined
    if (!recipe) {
      const known = this.store.recipes.map(row => `${row.id} "${row.name}"`).join(', ')
      throw new DotError('dot/invalid', `unknown recipe ${ref || '(missing recipe)'}; saved recipes: ${known || 'none'}`)
    }
    return recipe
  }

  /**
   * Body fields from tool args over a base body: an absent argument keeps the
   * base field, an explicitly empty string clears it. The result is validated
   * with the same contract a change input must pass, so a stored recipe can
   * never fail a create for shape reasons.
   */
  private recipeArgsBody(base: Partial<RecipeBody> | undefined, args: Record<string, unknown>): Omit<RecipeBody, 'requirements'> & { readonly requirements?: readonly Requirement[] } {
    const raw = (key: string): string | undefined => typeof args[key] === 'string' ? args[key] : undefined
    const text = (key: string, fallback?: string): string | undefined => {
      const given = raw(key)
      return given === undefined ? fallback : given.trim() || undefined
    }
    const goal = text('goal', base?.goal)
    if (!goal?.trim()) throw new DotError('dot/invalid', 'goal must be a non-empty English sentence')
    const requirements = args.requirements === undefined ? base?.requirements : requirementList(args.requirements)
    const constraints = args.constraints === undefined ? base?.constraints : constraintList(args.constraints)
    const dir = text('dir', base?.dir)
    if (dir !== undefined && !isAbsolute(dir)) throw new DotError('dot/invalid', 'dir must be an absolute directory')
    let access = base?.access
    const accessRaw = raw('access')
    if (accessRaw !== undefined) {
      if (accessRaw === 'read' || accessRaw === 'write') access = accessRaw
      else if (!accessRaw.trim()) access = undefined
      else throw new DotError('dot/invalid', 'access must be "read" or "write"')
    }
    let humanReview = base?.humanReview
    if (args.human_review !== undefined) humanReview = args.human_review === true ? true : undefined
    let isolation = base?.isolation
    const isolationRaw = raw('isolation')
    if (isolationRaw !== undefined) {
      if (isolationRaw === 'worktree') isolation = 'worktree'
      else if (isolationRaw === 'none' || !isolationRaw.trim()) isolation = undefined
      else throw new DotError('dot/invalid', 'isolation must be "none" or "worktree"')
    }
    const problem = inputContractError(requirements ?? [], [], constraints)
    if (problem) throw new DotError('dot/invalid', problem)
    const notes = text('notes', base?.notes)
    const deliverableLanguage = text('deliverable_language', base?.deliverableLanguage)
    const preset = text('preset', base?.preset)
    const model = text('model', base?.model)
    return {
      goal,
      ...(requirements !== undefined ? { requirements } : {}),
      ...(constraints && constraints.length > 0 ? { constraints } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(deliverableLanguage !== undefined ? { deliverableLanguage } : {}),
      ...(dir !== undefined ? { dir } : {}),
      ...(preset !== undefined ? { preset } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(access !== undefined ? { access } : {}),
      ...(humanReview !== undefined ? { humanReview } : {}),
      ...(isolation !== undefined ? { isolation } : {}),
    }
  }

  private async recipeSave(args: Record<string, unknown>): Promise<string> {
    const name = (typeof args.name === 'string' ? args.name : '').trim()
    if (!name) throw new DotError('dot/invalid', 'save requires name')
    if (this.store.recipe(name)) throw new DotError('dot/invalid', `a recipe named "${name}" exists already; revise it instead`)
    const fromTask = typeof args.from_task === 'string' ? args.from_task : ''
    let base: RecipeBody | undefined
    if (fromTask) {
      const change = this.store.work.change(fromTask)
      if (!change) throw new DotError('dot/invalid', `unknown change ${fromTask}`)
      const material = this.store.work.input(change.currentInputRef)
      const lastWork = this.store.work.listRuns()
        .filter(run => run.changeId === change.id && run.kind === 'work')
        .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))[0]
      const fromChange = this.recipeDirFromChange(change)
      base = {
        goal: material?.goal ?? '',
        requirements: material?.requirements ?? [],
        ...(material?.requirementsFromGoal !== undefined ? { requirementsFromGoal: material.requirementsFromGoal } : {}),
        ...(material?.constraints ? { constraints: material.constraints } : {}),
        ...(material?.deliverableLanguage ? { deliverableLanguage: material.deliverableLanguage } : {}),
        dir: fromChange.dir,
        ...(fromChange.isolation !== undefined ? { isolation: fromChange.isolation } : {}),
        ...(lastWork?.expectedPreset ? { preset: lastWork.expectedPreset } : {}),
        ...(lastWork?.access ? { access: lastWork.access } : {}),
      }
    }
    const body = this.recipeArgsBody(base, args)
    if (args.requirements !== undefined && body.requirements === undefined) {
      throw new DotError('dot/invalid', 'requirements must be a JSON array')
    }
    const requirementsFromGoal = args.requirements === undefined && (base === undefined || requirementsFollowGoal(base))
    const requirements = requirementsFromGoal ? goalRequirements(body.goal) : body.requirements ?? goalRequirements(body.goal)
    if (!body.dir) throw new DotError('dot/invalid', 'save requires an absolute dir (or from_task)')
    const now = this.now()
    let id = ''
    do { id = `rcp-${randomUUID().slice(0, 6)}` } while (this.store.recipe(id))
    const record: RecipeRecord = { ...body, requirements, requirementsFromGoal, dir: body.dir, id, name, revision: 1, history: [], outcomes: [], createdAt: now, updatedAt: now }
    await this.store.putRecipe(record)
    return `Saved recipe ${record.id} "${record.name}" rev 1.`
  }

  private async recipeRevise(recipe: RecipeRecord, args: Record<string, unknown>): Promise<string> {
    const reason = (typeof args.reason === 'string' ? args.reason : '').trim()
    if (!reason) throw new DotError('dot/invalid', 'revise requires reason naming what changed')
    const body = this.recipeArgsBody(recipe, args)
    const explicitRequirements = args.requirements !== undefined
    if (explicitRequirements && body.requirements === undefined) {
      throw new DotError('dot/invalid', 'requirements must be a JSON array')
    }
    const requirementsFromGoal = !explicitRequirements && requirementsFollowGoal(recipe)
    const requirements = explicitRequirements
      ? body.requirements!
      : requirementsFromGoal ? goalRequirements(body.goal) : recipe.requirements
    const name = (typeof args.name === 'string' && args.name.trim() ? args.name.trim() : recipe.name)
    const clash = this.store.recipe(name)
    if (clash && clash.id !== recipe.id) throw new DotError('dot/invalid', `a recipe named "${name}" exists already`)
    if (sameRecipeBody({ ...body, requirements, requirementsFromGoal, name }, recipe)) {
      throw new DotError('dot/invalid', 'revise changes nothing')
    }
    const next = reviseRecipeRecord(recipe, { ...body, requirements, requirementsFromGoal, name, reason }, this.now())
    await this.store.putRecipe(next)
    return `Revised recipe ${recipe.id} "${name}" → rev ${next.revision}.`
  }

  private async recipeRestore(recipe: RecipeRecord, args: Record<string, unknown>): Promise<string> {
    const reason = (typeof args.reason === 'string' ? args.reason : '').trim()
    if (!reason) throw new DotError('dot/invalid', 'restore requires reason')
    const revision = typeof args.revision === 'number' && Number.isInteger(args.revision) ? args.revision : undefined
    const version = revision === undefined ? undefined : recipeVersionAt(recipe, revision)
    if (revision === undefined || !version) {
      const known = recipe.history.map(row => row.revision).join(', ')
      throw new DotError('dot/invalid', `no revision ${revision ?? '?'} in ${recipe.id} history${known ? ` (recorded: ${known})` : ''}`)
    }
    const clash = this.store.recipe(version.name)
    if (clash && clash.id !== recipe.id) throw new DotError('dot/invalid', `a recipe named "${version.name}" exists already`)
    const next = reviseRecipeRecord(recipe, { ...recipeBody(version), name: version.name, reason }, this.now())
    await this.store.putRecipe(next)
    return `Restored recipe ${recipe.id} "${version.name}" to rev ${revision} content as rev ${next.revision}.`
  }

  // ---- recipe proposals -------------------------------------------------

  /** Persist a pending proposal; at most one pending per recipe. */
  private async newRecipeProposal(input: {
    recipe: RecipeRecord
    kind: 'restore' | 'revise'
    targetRevision?: number
    patch?: RecipeProposalPatch
    reason: string
    origin: 'reflection'
  }): Promise<Proposal | undefined> {
    if (this.pendingRecipeProposal(input.recipe.id)) return undefined
    let id = ''
    do { id = `rpp-${randomUUID().slice(0, 6)}` } while (this.store.proposal(id))
    const proposal: Proposal = {
      id,
      source: input.origin,
      target: {
        kind: 'recipe',
        recipeId: input.recipe.id,
        baseRevision: input.recipe.revision,
        action: input.kind,
      },
      before: null,
      after: input.kind === 'restore'
        ? { ...(input.targetRevision !== undefined ? { targetRevision: input.targetRevision } : {}) }
        : input.patch ?? {},
      reason: input.reason,
      status: 'pending',
      createdAt: this.now(),
    }
    // The recipe may be gone by the write (a reset or a delete raced the sweep);
    // a proposal without its recipe is an orphan that survives restart.
    if (!this.store.recipes.some(row => row.id === input.recipe.id)) return undefined
    await this.store.putProposal(proposal)
    this.queueRecipeNotice(`Recipe proposal ${proposal.id} for ${input.recipe.id} "${input.recipe.name}" (${input.kind}, ${input.origin}): ${input.reason} Review it and decide with dot_recipe action=decide.`, true)
    return proposal
  }

  private queueRecipeNotice(text: string, wake = false): void {
    const kind = 'recipe-proposal'
    const sessionId = this.store.dotSessionId ?? ''
    const notice: Notice = {
      sessionId, kind, text, at: this.now(),
      display: { kind, sessionId, summary: text },
    }
    if (wake) this.batcher.push(notice)
    else this.batcher.hold(notice)
  }

  /**
   * The reflection pass files one recipe proposal. `restore` names an earlier
   * revision; `revise` carries the same fields dot_recipe revise accepts, with
   * requirements/constraints as JSON strings like the tool schema declares.
   */
  async reflectionRecipePropose(args: Record<string, unknown>): Promise<string> {
    return this.track(() => this.serial(async () => {
      const recipe = this.requireRecipe(typeof args.recipe === 'string' ? args.recipe : '')
      const reason = (typeof args.reason === 'string' ? args.reason : '').trim()
      if (!reason) throw new DotError('dot/invalid', 'propose requires reason')
      const action = args.action
      if (action !== 'restore' && action !== 'revise') throw new DotError('dot/invalid', 'action must be "restore" or "revise"')
      if (this.pendingRecipeProposal(recipe.id)) throw new DotError('dot/invalid', `a proposal is already pending for recipe ${recipe.id}`)
      if (action === 'restore') {
        const revision = typeof args.revision === 'number' && Number.isInteger(args.revision) ? args.revision : undefined
        if (revision === undefined || !recipeVersionAt(recipe, revision)) {
          throw new DotError('dot/invalid', `no revision ${revision ?? '?'} in ${recipe.id} history (recorded: ${recipe.history.map(row => row.revision).join(', ') || 'none'})`)
        }
        const proposal = await this.newRecipeProposal({ recipe, kind: 'restore', targetRevision: revision, reason, origin: 'reflection' })
        return `Proposed restoring recipe ${recipe.id} "${recipe.name}" to rev ${revision} content (proposal ${proposal!.id}); Dorothy will review it.`
      }
      const body = this.recipeArgsBody(recipe, args)
      // Parse the JSON-string fields through the same validators a revise
      // uses; requirementList tolerates unparsable strings, so an explicit
      // value that parsed to nothing is rejected like recipeRevise does.
      const patchRequirements = args.requirements !== undefined ? requirementList(args.requirements) : undefined
      if (args.requirements !== undefined && patchRequirements === undefined) {
        throw new DotError('dot/invalid', 'requirements must be a JSON array')
      }
      const patch: RecipeProposalPatch = {
        ...(args.goal !== undefined ? { goal: body.goal } : {}),
        ...(patchRequirements !== undefined ? { requirements: patchRequirements } : {}),
        ...(args.constraints !== undefined ? { constraints: constraintList(args.constraints) ?? [] } : {}),
        ...(args.notes !== undefined ? { notes: body.notes ?? '' } : {}),
      }
      if (Object.keys(patch).length === 0) throw new DotError('dot/invalid', 'revise proposal needs at least one of goal, requirements, constraints, notes')
      // A patch that merges into the current body unchanged is refused at
      // submit, like recipeRevise's 'revise changes nothing'.
      if (sameRecipeBody({ ...mergedRecipeBody(recipe, patch), name: recipe.name }, recipe)) {
        throw new DotError('dot/invalid', 'revise proposal changes nothing')
      }
      const proposal = await this.newRecipeProposal({ recipe, kind: 'revise', patch, reason, origin: 'reflection' })
      return `Proposed revising recipe ${recipe.id} "${recipe.name}" (proposal ${proposal!.id}); Dorothy will review it.`
    }))
  }

  /**
   * Approval applies through the same revise/restore paths dot uses; a recipe
   * that moved past baseRevision marks the proposal stale instead of applying.
   * The caller owns the settings serial lane.
   */
  private async decideRecipeProposalNow(proposal: Proposal, allow: boolean, actor: 'human' | 'dot'): Promise<string> {
    if (proposal.target.kind !== 'recipe') throw new DotError('dot/invalid', `proposal ${proposal.id} is not a recipe proposal`)
    const target = proposal.target
    const decidedAt = this.now()
    if (!allow) {
      await this.store.putProposal({ ...proposal, status: 'declined', decidedAt })
      if (actor === 'human') this.queueRecipeNotice(`Recipe proposal ${proposal.id} for ${target.recipeId} was declined by the human.`)
      return `Declined recipe proposal ${proposal.id}.`
    }
    const recipe = this.store.recipes.find(row => row.id === target.recipeId)
    if (!recipe) {
      await this.store.putProposal({ ...proposal, status: 'stale', decidedAt })
      throw new DotError('dot/invalid', `recipe ${target.recipeId} no longer exists`)
    }
    if (recipe.revision !== target.baseRevision) {
      await this.store.putProposal({ ...proposal, status: 'stale', decidedAt })
      throw new DotError('dot/invalid', `recipe ${recipe.id} is now rev ${recipe.revision}; proposal ${proposal.id} was made against rev ${target.baseRevision} and is stale`)
    }
    const reason = `Approved proposal ${proposal.id}: ${proposal.reason}`
    let text: string
    if (target.action === 'restore') {
      text = await this.recipeRestore(recipe, { revision: this.recipeProposalTargetRevision(proposal), reason })
    } else {
      const patch = this.recipeProposalPatch(proposal) ?? {}
      const patchArgs: Record<string, unknown> = { reason }
      if (patch.goal !== undefined) patchArgs.goal = patch.goal
      if (patch.requirements !== undefined) patchArgs.requirements = patch.requirements
      if (patch.constraints !== undefined) patchArgs.constraints = patch.constraints
      if (patch.notes !== undefined) patchArgs.notes = patch.notes
      text = await this.recipeRevise(recipe, patchArgs)
    }
    await this.store.putProposal({ ...proposal, status: 'approved', decidedAt })
    if (actor === 'human') this.queueRecipeNotice(`Recipe proposal ${proposal.id} for ${recipe.id} "${recipe.name}" was approved by the human. ${text}`)
    return `${text} Proposal ${proposal.id} approved.`
  }

  /**
   * The [recipes] section of the reflection instruction: up to three recipes
   * with at least three finished outcomes on the current revision, most recent
   * result first so a recipe with new outcomes is not crowded out, with
   * objective per-revision counts for earlier restorable revisions.
   */
  private reflectionRecipeHints(): string {
    const finished = (row: { readonly accepted: number; readonly cancelled: number }) => row.accepted + row.cancelled
    const candidates = this.store.recipes
      .map(recipe => {
        const live = this.liveRecipeChanges(recipe.id)
        return { recipe, live, latest: mergeRecipeOutcomes(recipe.outcomes, live)[0]?.at ?? 0 }
      })
      .sort((a, b) => b.latest - a.latest)
    const rows: string[] = []
    for (const { recipe, live } of candidates) {
      if (rows.length >= 3) break
      const stats = recipeRevisionStats(recipe, live)
      const current = stats.find(row => row.revision === recipe.revision)
      if (!current || finished(current) < 3) continue
      const earlier = stats
        .filter(row => row.revision < recipe.revision && recipeVersionAt(recipe, row.revision) !== undefined && finished(row) >= 1)
        .slice(0, 3)
        .map(row => `  rev ${row.revision}: ${row.accepted} accepted, ${row.cancelled} cancelled, ${(row.failedRounds / finished(row)).toFixed(1)} failed rounds avg${row.avgTokens !== undefined ? `, avg per accepted ${formatTokens(row.avgTokens)} tok` : ''}`)
      rows.push([`- ${recipe.id} "${recipe.name}" rev ${recipe.revision} — ${recipeStatsLine(recipe, live)}`, ...earlier].join('\n'))
    }
    return rows.join('\n')
  }

  /** Live changes tagged with a recipe, reduced to what its stats need. */
  private liveRecipeChanges(recipeId: string): LiveRecipeChange[] {
    const runs = this.store.work.listRuns()
    return this.store.work.listChanges().flatMap(change => {
      if (change.recipe?.id !== recipeId) return []
      const own = runs.filter(run => run.changeId === change.id)
      const terminal = changeIsTerminal(change, own)
      return [{
        changeId: change.id,
        title: change.title,
        revision: change.recipe.revision,
        terminal,
        accepted: change.closeout !== undefined,
        failedRounds: terminal ? this.store.work.failedRoundsAcrossInputs(change.id) : 0,
        ...runCostTotals(own),
        at: change.updatedAt,
      }]
    })
  }

  private recipeListText(): string {
    const rows = this.store.recipes
    if (rows.length === 0) return 'No recipes.'
    return rows.map(recipe => `${recipe.id} "${recipe.name}" rev ${recipe.revision} — ${recipeStatsLine(recipe, this.liveRecipeChanges(recipe.id))}`).join('\n')
  }

  private recipeReadText(recipe: RecipeRecord): string {
    const live = this.liveRecipeChanges(recipe.id)
    return JSON.stringify({
      id: recipe.id,
      name: recipe.name,
      revision: recipe.revision,
      ...(recipe.reason !== undefined ? { reason: recipe.reason } : {}),
      goal: recipe.goal,
      requirements: recipe.requirements,
      requirementsFromGoal: requirementsFollowGoal(recipe),
      constraints: recipe.constraints ?? [],
      ...(recipe.notes !== undefined ? { notes: recipe.notes } : {}),
      ...(recipe.deliverableLanguage !== undefined ? { deliverableLanguage: recipe.deliverableLanguage } : {}),
      ...(recipe.dir !== undefined ? { dir: recipe.dir } : {}),
      ...(recipe.preset !== undefined ? { preset: recipe.preset } : {}),
      ...(recipe.model !== undefined ? { model: recipe.model } : {}),
      ...(recipe.access !== undefined ? { access: recipe.access } : {}),
      ...(recipe.humanReview !== undefined ? { humanReview: recipe.humanReview } : {}),
      ...(recipe.isolation !== undefined ? { isolation: recipe.isolation } : {}),
      history: recipe.history.map(row => ({
        ...recipeBody(row), requirementsFromGoal: requirementsFollowGoal(row),
        revision: row.revision, name: row.name, ...(row.reason !== undefined ? { reason: row.reason } : {}), at: row.at,
      })),
      stats: recipeRevisionStats(recipe, live),
      outcomes: mergeRecipeOutcomes(recipe.outcomes, live).slice(0, 10),
      ...(this.pendingRecipeProposal(recipe.id) ? { pendingProposal: this.pendingRecipeProposal(recipe.id) } : {}),
    })
  }

  /** The recipe a change tag names, when that exact recipe still exists. */
  private taggedRecipe(change: ChangeRecord | undefined): RecipeRecord | undefined {
    const tag = change?.recipe
    if (!tag) return undefined
    const recipe = this.store.recipe(tag.id)
    return recipe && recipe.id === tag.id ? recipe : undefined
  }

  // ---- history: the record dot looks things up in ----------------------

  /** The sessions a search covers, newest first: dot's own segments, then the sessions on its ledger. */
  private historySessions(scope: 'all' | 'own' | 'tasks', since?: number): { sessionId: string; what: string; own: boolean }[] {
    const out: { sessionId: string; what: string; own: boolean }[] = []
    if (scope !== 'tasks') {
      const current = this.store.dotSessionId
      if (current) out.push({ sessionId: current, what: 'Your conversation, current session', own: true })
    }
    const rest: { readonly activity: number; readonly row: { sessionId: string; what: string; own: boolean } }[] = []
    if (scope !== 'tasks') {
      for (const past of this.store.pastSegments) {
        if (since !== undefined && past.endedAt < since) continue
        const span = past.startedAt > 0 ? ` (${stamp(past.startedAt)} to ${stamp(past.endedAt)})` : ` (until ${stamp(past.endedAt)})`
        rest.push({ activity: past.endedAt, row: { sessionId: past.sessionId, what: `Your conversation, earlier session${span}`, own: true } })
      }
    }
    if (scope !== 'own') {
      for (const task of this.store.list()) {
        if (since !== undefined && task.updatedAt < since && task.status === 'idle') continue
        rest.push({ activity: task.updatedAt, row: { sessionId: task.sessionId, what: `Task "${task.title}"${task.status === 'archived' ? ' (archived)' : ''}`, own: false } })
      }
    }
    rest.sort((a, b) => b.activity - a.activity)
    return [...out, ...rest.map(item => item.row)]
  }

  /** Recent activity for reflection: stricter than search, so archived old tasks do not count as recent. */
  private reflectionSessions(since?: number): { sessionId: string; what: string; own: boolean }[] {
    const out: { sessionId: string; what: string; own: boolean }[] = []
    const current = this.store.dotSessionId
    if (current) out.push({ sessionId: current, what: 'Your conversation, current session', own: true })
    const rest: { readonly activity: number; readonly row: { sessionId: string; what: string; own: boolean } }[] = []
    for (const past of this.store.pastSegments) {
      if (since !== undefined && past.endedAt < since) continue
      const span = past.startedAt > 0 ? ` (${stamp(past.startedAt)} to ${stamp(past.endedAt)})` : ` (until ${stamp(past.endedAt)})`
      rest.push({ activity: past.endedAt, row: { sessionId: past.sessionId, what: `Your conversation, earlier session${span}`, own: true } })
    }
    for (const task of this.store.list()) {
      if (since !== undefined && task.updatedAt < since && task.status !== 'running') continue
      rest.push({ activity: task.updatedAt, row: { sessionId: task.sessionId, what: `Task "${task.title}"${task.status === 'archived' ? ' (archived)' : ''}`, own: false } })
    }
    rest.sort((a, b) => b.activity - a.activity)
    return [...out, ...rest.map(item => item.row)].slice(0, 50)
  }

  private describeSession(sessionId: string): { sessionId: string; what: string; own: boolean } {
    return this.historySessions('all').find(row => row.sessionId === sessionId) ?? { sessionId, what: 'Session not on your ledger', own: false }
  }

  /**
   * Find earlier messages. Every word of the query has to occur in one message;
   * the search reads the session logs themselves, so nothing has to be kept in step.
   */
  async searchHistory(input: { query: string; sessionId?: string; scope?: string; tools?: boolean; limit?: number; since?: string; signal?: AbortSignal }): Promise<string> {
    const terms = queryTerms(input.query)
    if (terms.length === 0) throw new DotError('dot/invalid', 'query must hold at least one word')
    const sinceAt = input.since === undefined ? undefined : Date.parse(input.since)
    if (input.since !== undefined && (!/^\d{4}-\d{2}-\d{2}/.test(input.since) || Number.isNaN(sinceAt))) {
      throw new DotError('dot/invalid', 'since must be an ISO 8601 date or date-time')
    }
    const scope = input.scope === 'own' || input.scope === 'tasks' ? input.scope : 'all'
    const only = input.sessionId?.trim()
    const candidates = only ? [this.describeSession(only)] : this.historySessions(scope, sinceAt)
    const targets = candidates.slice(0, SEARCH_SESSIONS_MAX)
    const limit = Math.max(1, Math.min(Math.trunc(input.limit ?? SEARCH_LIMIT_DEFAULT), SEARCH_LIMIT_MAX))
    const groups: SessionHits[] = []
    let failed = 0
    const batchSize = 8
    for (let start = 0; start < targets.length; start += batchSize) {
      input.signal?.throwIfAborted()
      const batch = targets.slice(start, start + batchSize)
      const results = await Promise.all(batch.map(async target => {
        try {
          const events = await this.host.readEvents(target.sessionId)
          return { ok: true as const, target, events }
        } catch (error) {
          return { ok: false as const, target, error }
        }
      }))
      input.signal?.throwIfAborted()
      for (const item of results) {
        if (!item.ok) {
          if (only) throw new DotError('dot/unknown-session', `session ${only} could not be read: ${messageOf(item.error)}`)
          failed++
          continue
        }
        const rows = historyRows(item.events, input.tools === true, LOOKUP_TOOLS)
        const hits = searchRows(sinceAt === undefined ? rows : rows.filter(row => row.at >= sinceAt), terms).reverse()
        if (hits.length > 0) groups.push({ ...item.target, hits })
      }
    }
    groups.sort((a, b) => b.hits[0]!.at - a.hits[0]!.at)
    return formatSearch({ query: input.query.trim(), groups, limit, searched: targets.length - failed, skipped: candidates.length - targets.length, failed, readTool: TOOL.readHistory })
  }

  /** Read a stretch of one session word for word: around a position, or its last messages. */
  async readHistory(input: { sessionId: string; seq?: number; before?: number; after?: number; tools?: boolean }): Promise<string> {
    const sessionId = input.sessionId.trim()
    if (!sessionId) throw new DotError('dot/invalid', 'session_id must be non-empty')
    let events
    try { events = await this.host.readEvents(sessionId) } catch (error) {
      throw new DotError('dot/unknown-session', `session ${sessionId} could not be read: ${messageOf(error)}`)
    }
    const bound = (value: number | undefined) => Math.max(0, Math.min(Math.trunc(value ?? READ_ROWS_DEFAULT), READ_ROWS_MAX))
    const window = windowRows(historyRows(events, input.tools === true, LOOKUP_TOOLS), { ...input.seq === undefined ? {} : { seq: Math.trunc(input.seq) }, before: bound(input.before), after: bound(input.after) })
    return formatRead({ ...this.describeSession(sessionId), ...window })
  }

  // ---- agreements and cognition: what dot knows in every conversation ----

  /** Run queued agreements/cognition changes one at a time, so none is lost. */
  private withKnowledge<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new DotError('dot/disposed', 'dot is shutting down'))
    if (this.resetting) return Promise.reject(new DotError('dot/reset-busy', 'factory reset is in progress'))
    const run = this.knowledgeLane.then(() => { this.assertOpen(); return work() })
    this.knowledgeLane = run.catch(() => undefined)
    return run
  }

  /** How many cognition entries reach the prompt this service renders; pinned entries always do on top. */
  private get cognitionPromptEntries(): number { return this.options.cognitionPromptEntries ?? COGNITION_PROMPT_ENTRIES_DEFAULT }

  async knowledgeView(): Promise<KnowledgeView> {
    const undo = this.store.agreementEntriesUndo
    return {
      agreements: { entries: this.store.agreementEntries, canUndo: undo !== undefined && !sameEntries(undo, this.store.agreementEntries) },
      cognition: { entries: cognitionWithActive(this.store.cognitionEntries, this.cognitionPromptEntries), history: this.store.cognitionEntryHistory },
    }
  }

  /** Map a memory-layer refusal to the service error shape the tools report. */
  private knowledgeError(error: unknown): DotError {
    return error instanceof KnowledgeError ? new DotError(error.code, error.message) : error instanceof DotError ? error : new DotError('dot/invalid', messageOf(error))
  }

  /** dot adds one of the human's own requirements, in their words. */
  async agreementAdd(text: string): Promise<string> {
    return this.withKnowledge(async () => {
      if (this.store.settings.locks?.agreements) throw new DotError('dot/setting-locked', 'agreements are locked by the human; use dot_settings (action=propose) for the change you want')
      const before = this.store.agreementEntries
      let after: readonly AgreementEntry[]
      try { after = applyAgreementEdit(before, { op: 'add', text }, this.now(), () => this.store.nextKnowledgeId('a')) } catch (error) {
        throw this.knowledgeError(error)
      }
      if (sameEntries(after, before)) return 'That is already one of your agreements.'
      await this.store.setAgreementEntries(after)
      await this.afterAgreementsChange(before, after, 'dot')
      return 'Recorded as an agreement. The [agreements] block of this session still shows them as they were when it started; your next session shows the new one.'
    })
  }

  /** dot drops one agreement the human asked it to drop. */
  async agreementRemove(text: string): Promise<string> {
    return this.withKnowledge(async () => {
      if (this.store.settings.locks?.agreements) throw new DotError('dot/setting-locked', 'agreements are locked by the human; use dot_settings (action=propose) for the change you want')
      const before = this.store.agreementEntries
      let target: AgreementEntry
      try { target = matchEntry(before, text, 'agreement') } catch (error) {
        throw this.knowledgeError(error)
      }
      const after = before.filter(entry => entry.id !== target.id)
      await this.store.setAgreementEntries(after)
      await this.afterAgreementsChange(before, after, 'dot')
      return `Removed this agreement: "${target.text}".`
    })
  }

  /** dot records one new cognition entry. */
  async cognitionAdd(text: string): Promise<string> {
    return this.withKnowledge(async () => {
      const before = this.store.cognitionEntries
      let after: readonly CognitionEntry[]
      try {
        after = applyCognitionEdit(before, { op: 'add', text }, this.now(), () => this.store.nextKnowledgeId('c'))
        checkModelWrites(before, after)
      } catch (error) {
        throw this.knowledgeError(error)
      }
      if (sameEntries(after, before)) return 'That is already in your cognition.'
      const added = after.find(entry => !before.some(earlier => earlier.id === entry.id))
      const woken = added ? undefined : after.find(entry => before.some(earlier => earlier.id === entry.id && earlier.seenAt !== entry.seenAt))
      await this.store.setCognitionEntries(after, this.now())
      await this.afterCognitionChange(before, after, 'dot', added?.id ?? woken?.id)
      if (!added) return 'That is already in your cognition.'
      return 'Recorded in your cognition. The [cognition] block of this session still shows what it showed when it started; your next session shows the new one.'
    })
  }

  /** dot replaces the text of the cognition entry `match` names — pinned entries belong to the human. */
  async cognitionUpdate(match: string, text: string): Promise<string> {
    return this.withKnowledge(async () => {
      const before = this.store.cognitionEntries
      let target: CognitionEntry
      try { target = matchEntry(before, match, 'cognition', 'match') } catch (error) {
        throw this.knowledgeError(error)
      }
      if (target.pinned === true) throw new DotError('dot/pinned', `"${target.text}" is pinned by the human; only the human can change it`)
      let after: readonly CognitionEntry[]
      try {
        after = applyCognitionEdit(before, { op: 'edit', id: target.id, text }, this.now(), () => this.store.nextKnowledgeId('c'))
        checkModelWrites(before, after)
      } catch (error) {
        throw this.knowledgeError(error)
      }
      await this.store.setCognitionEntries(after, this.now())
      await this.afterCognitionChange(before, after, 'dot', target.id)
      return 'Updated that cognition entry. The [cognition] block of this session still shows what it showed when it started; your next session shows the new one.'
    })
  }

  /** dot deletes the cognition entry `match` names — pinned entries belong to the human. */
  async cognitionRemove(match: string): Promise<string> {
    return this.withKnowledge(async () => {
      const before = this.store.cognitionEntries
      let target: CognitionEntry
      try { target = matchEntry(before, match, 'cognition', 'match') } catch (error) {
        throw this.knowledgeError(error)
      }
      if (target.pinned === true) throw new DotError('dot/pinned', `"${target.text}" is pinned by the human; only the human can remove it`)
      const after = before.filter(entry => entry.id !== target.id)
      await this.store.setCognitionEntries(after, this.now())
      await this.afterCognitionChange(before, after, 'dot')
      return `Removed this cognition entry: "${target.text}".`
    })
  }

  /** List or search all stored cognition entries (pinned, active, and dormant) with offset/limit paging. */
  async cognitionList(input?: { readonly query?: string; readonly offset?: number; readonly limit?: number }): Promise<string> {
    const ranked = cognitionWithActive(this.store.cognitionEntries, this.cognitionPromptEntries)
    if (ranked.length === 0) return 'No cognition entries yet.'
    const query = input?.query === undefined ? undefined : normalizeEntry(input.query)
    const matched = filterCognitionEntries(ranked, query)
    if (matched.length === 0) return `No cognition entries match "${query}" (${ranked.length} stored).`
    const rawOffset = input?.offset ?? 0
    if (!Number.isFinite(rawOffset) || rawOffset < 0) throw new DotError('dot/invalid', 'offset must be a non-negative integer')
    const offset = Math.trunc(rawOffset)
    const rawLimit = input?.limit ?? 40
    if (!Number.isFinite(rawLimit) || rawLimit < 1) throw new DotError('dot/invalid', 'limit must be a positive integer')
    const limit = Math.min(100, Math.trunc(rawLimit))
    const page = matched.slice(offset, offset + limit)
    if (page.length === 0) return `No cognition entries at offset ${offset} (${matched.length} matched).`
    const start = offset + 1
    const end = offset + page.length
    const scope = query
      ? `Matching cognition entries for "${query}" (${start}–${end} of ${matched.length}; ${ranked.length} total)`
      : `Cognition entries (${start}–${end} of ${matched.length}; prompt limit ${this.cognitionPromptEntries})`
    const lines = page.map(entry => `- [${entry.pinned === true ? 'pinned' : entry.active ? 'active' : 'dormant'}] ${entry.text}`)
    const next = offset + page.length < matched.length ? `\nMore entries remain; pass offset=${offset + page.length} to continue.` : ''
    return `${scope}:\n${lines.join('\n')}${next}`
  }

  /** The reflection pass searches every stored cognition entry, twenty per page, with ids for its ops. */
  async reflectionCognitionSearch(input: { readonly query?: string; readonly offset?: number }): Promise<string> {
    const ranked = cognitionWithActive(this.store.cognitionEntries, this.cognitionPromptEntries)
    if (ranked.length === 0) return 'No cognition entries yet.'
    const query = input.query === undefined ? undefined : normalizeEntry(input.query)
    const matched = filterCognitionEntries(ranked, query)
    if (matched.length === 0) return `No cognition entries match "${query}" (${ranked.length} stored).`
    const rawOffset = input.offset ?? 0
    if (!Number.isFinite(rawOffset) || rawOffset < 0) throw new DotError('dot/invalid', 'offset must be a non-negative integer')
    const offset = Math.trunc(rawOffset)
    const page = matched.slice(offset, offset + 20)
    if (page.length === 0) return `No cognition entries at offset ${offset} (${matched.length} matched).`
    const start = offset + 1
    const end = offset + page.length
    const scope = query
      ? `Cognition entries matching "${query}" (${start}–${end} of ${matched.length})`
      : `Cognition entries (${start}–${end} of ${matched.length})`
    const lines = page.map(reflectionCognitionLine)
    const next = offset + page.length < matched.length ? `\nMore entries remain; pass offset=${offset + page.length} to continue.` : ''
    return `${scope}:\n${lines.join('\n')}${next}`
  }

  /** dot_settings proposal approval carries bulk text: identical lines reuse their stored entry. */
  async setAgreements(text: string, by: 'human' | 'dot' = 'human'): Promise<KnowledgeView> {
    return this.withKnowledge(async () => {
      const before = this.store.agreementEntries
      const after = agreementEntriesFromText(text, before, this.now(), () => this.store.nextKnowledgeId('a'), true)
      if (!sameEntries(after, before)) {
        await this.store.setAgreementEntries(after)
        await this.afterAgreementsChange(before, after, by)
      }
      return this.knowledgeView()
    })
  }

  /** One panel edit on the agreements: add, edit or remove a single entry. */
  async editAgreements(edit: KnowledgeEdit): Promise<KnowledgeView> {
    return this.withKnowledge(async () => {
      const before = this.store.agreementEntries
      let after: readonly AgreementEntry[]
      try { after = applyAgreementEdit(before, parseKnowledgeEdit(edit, 'agreements'), this.now(), () => this.store.nextKnowledgeId('a')) } catch (error) {
        throw this.knowledgeError(error)
      }
      if (!sameEntries(after, before)) {
        await this.store.setAgreementEntries(after)
        await this.afterAgreementsChange(before, after, 'human')
      }
      return this.knowledgeView()
    })
  }

  /** Put the agreements back to what they were before their latest change, whoever made it. */
  async undoAgreements(): Promise<KnowledgeView> {
    return this.withKnowledge(async () => {
      const before = this.store.agreementEntries
      if (!(await this.store.undoAgreements())) throw new DotError('dot/nothing-to-undo', 'there is no earlier version of the agreements')
      await this.afterAgreementsChange(before, this.store.agreementEntries, 'human')
      return this.knowledgeView()
    })
  }

  /** One panel edit on cognition: add, edit, remove or pin a single entry. */
  async editCognition(edit: KnowledgeEdit): Promise<KnowledgeView> {
    return this.withKnowledge(async () => {
      const before = this.store.cognitionEntries
      let after: readonly CognitionEntry[]
      try { after = applyCognitionEdit(before, parseKnowledgeEdit(edit, 'cognition'), this.now(), () => this.store.nextKnowledgeId('c')) } catch (error) {
        throw this.knowledgeError(error)
      }
      if (!sameEntries(after, before)) {
        await this.store.setCognitionEntries(after, this.now())
        await this.afterCognitionChange(before, after, 'human')
      }
      return this.knowledgeView()
    })
  }

  /** The reflection pass's ops, applied together or not at all; [] saves nothing. */
  private async applyCognitionOps(raw: string, baseVersion: number): Promise<void> {
    return this.withKnowledge(async () => {
      if (this.store.cognitionVersion !== baseVersion) throw new DotError('dot/stale-reflection', 'cognition changed since this reflection started')
      const before = this.store.cognitionEntries
      let ops: ReturnType<typeof parseCognitionOps>
      let after: readonly CognitionEntry[]
      try {
        ops = parseCognitionOps(raw)
        after = applyCognitionOps(before, ops, this.now(), () => this.store.nextKnowledgeId('c'))
        checkModelWrites(before, after)
      } catch (error) {
        throw this.knowledgeError(error)
      }
      if (ops.length === 0 || sameEntries(after, before)) return
      await this.store.setCognitionEntries(after, this.now())
      await this.afterCognitionChange(before, after, 'reflection')
    })
  }

  /** Put an earlier cognition entry list back; the list it replaces joins the history too. */
  async restoreCognition(at: number): Promise<KnowledgeView> {
    return this.withKnowledge(async () => {
      const before = this.store.cognitionEntries
      if (!(await this.store.restoreCognition(at, this.now()))) throw new DotError('dot/unknown-version', 'no earlier cognition version has that timestamp')
      if (!sameEntries(this.store.cognitionEntries, before)) await this.afterCognitionChange(before, this.store.cognitionEntries, 'human')
      return this.knowledgeView()
    })
  }

  // ---- background reflection -------------------------------------------

  /** The submission tool calls this; the pass must be the one currently running. */
  reflectionSubmit(ops: string, agreementNotes: string | undefined, sessionId: string): Promise<string> {
    // Same lane as `say`: a submission can never interleave with a human message
    // between reading agreementNotes and clearing them, so a fresh note is not
    // wiped by a message that carried the previous one.
    return this.serial(() => this.reflection.submit(ops, agreementNotes, sessionId))
  }

  /** Reflection passes remembered for the trajectory view, oldest first. */
  reflectionRuns(): readonly ReflectionRun[] { return this.store.reflections }

  /** The stored trajectory of one reflection pass; only ids the store remembers are readable. */
  async reflectionTrajectory(sessionId: string): Promise<TrajectoryView> {
    const id = sessionId.trim()
    if (!id || !this.store.reflections.some(run => run.sessionId === id)) throw new DotError('dot/unknown-reflection', `no reflection pass ${id}`)
    return this.reflection.trajectory(id)
  }

  /** dot's own change only updates the segment's seen snapshot when it was in step; a panel edit never does. */
  private async afterAgreementsChange(before: readonly AgreementEntry[], after: readonly AgreementEntry[], by: 'human' | 'dot'): Promise<void> {
    if (by !== 'dot') return
    const segment = this.store.segment
    if (!segment) return
    if ((segment.agreementsSeen ?? segment.agreements ?? '') === agreementsSection(before)) await this.store.noteAgreementsSeen(agreementsSection(after))
  }

  private async afterCognitionChange(before: readonly CognitionEntry[], after: readonly CognitionEntry[], by: 'human' | 'dot' | 'reflection', touchedId?: string): Promise<void> {
    if (by !== 'dot') return
    const segment = this.store.segment
    if (!segment) return
    if ((segment.cognitionSeen ?? segment.cognition ?? '') !== cognitionSection(before, this.cognitionPromptEntries)) return
    // A change dot made in step is invisible to the prompt… unless it promoted
    // a dormant entry dot did not touch. That promotion lands at the next
    // message through the normal prompt-changed rollover instead.
    const wasActive = new Set(cognitionWithActive(before, this.cognitionPromptEntries).filter(entry => entry.active).map(entry => entry.id))
    if (cognitionWithActive(after, this.cognitionPromptEntries).some(entry => entry.active && !wasActive.has(entry.id) && entry.id !== touchedId)) return
    await this.store.noteCognitionSeen(cognitionSection(after, this.cognitionPromptEntries))
  }

  // ---- host events -----------------------------------------------------

  onStatus(sessionId: string, status: 'running' | 'idle'): void {
    if (this.closing) return
    if (status === 'idle') this.lifecycle.clearRetry(sessionId)
    if (this.isDot(sessionId)) {
      if (status === 'running') { this.idleSince = undefined; this.idleChecker.cancel(); this.cancelFakeRunningTimer() }
      else { this.idleSince ??= this.now(); this.batcher.wake(); this.armIdleCheck() }
      return
    }
    if (status === 'running') this.abortQuietWait(sessionId, 'running', false)
    void this.store.apply({ type: 'status', sessionId, status, at: this.now() }, this.pending.list())
    this.armIdleCheck()
  }

  onTurnEnd(sessionId: string): Promise<void> {
    if (this.closing) return Promise.resolve()
    return this.track(() => this.onTurnEndNow(sessionId))
  }

  private lookupBackgroundAgent(sessionId: string): BackgroundAgentLike | undefined {
    try {
      const agent = getAgentsService(this.getService)?.get?.(sessionId)
      if (agent && typeof agent.id === 'string' && typeof agent.status === 'string') return agent
    } catch { /* optional host agents registry */ }
    return undefined
  }

  private formatKilledJobsSummary(killed: readonly KilledJobSummary[]): string {
    if (killed.length === 0) return ''
    const lines = killed.map(job => job.outputTail ? `- ${job.name}: ${clip(job.outputTail, 160)}` : `- ${job.name}`)
    return `\n[background timeout: stopped ${killed.length} job(s) after 30m limit]\n${lines.join('\n')}`
  }

  private async onTurnEndNow(sessionId: string): Promise<void> {
    if (this.closing) return
    this.ensureBackgroundJobsSubscription()
    const owned = this.store.work.sessionRun(sessionId)
    if (owned && this.lifecycle.isQuietWaitAbandoned(sessionId)) return

    const isOpenOwned = owned !== undefined && owned.phase !== 'completed' && owned.phase !== 'failed' && owned.phase !== 'stopped'
    if (isOpenOwned) {
      await observeRun(this.store.work, this.runHost(), owned.id, this.now()).catch(error => {
        this.options.log?.(`dsh-dot: run ${owned.id} was not observed: ${messageOf(error)}`)
      })
    }
    if (this.closing || this.isDot(sessionId) || !this.liveTask(sessionId)) return

    let timeoutSummary = ''
    if (isOpenOwned) {
      const liveJobs = runningJobs(this.getService, sessionId)
      const hasSubagents = liveJobs.length > 0 ? false : await activeSubagentTree(this.getService, sessionId)
      const agent = this.lookupBackgroundAgent(sessionId)
      const agentStatus = agent?.status ?? (this.host.isRunning(sessionId) ? 'running' : 'idle')
      if (agentStatus !== 'idle') return
      if (liveJobs.length > 0 || hasSubagents) {
        const waitStartedAt = this.now()
        const waitController = this.lifecycle.beginQuietWait(sessionId, waitStartedAt)
        const limitController = new AbortController()
        const limitMs = this.options.backgroundLimitMs ?? BACKGROUND_LIMIT_MS
        const limitHandle = this.timer.set(() => {
          if (!limitController.signal.aborted) limitController.abort('background-timeout')
        }, limitMs)
        ;(limitHandle as { unref?: () => void } | undefined)?.unref?.()
        this.armIdleCheck()
        const waitAgent: BackgroundAgentLike = agent ?? { id: sessionId, status: 'idle' }
        let quiet = false
        try {
          quiet = await untilQuiet(
            this.getService,
            waitAgent,
            AbortSignal.any([waitController.signal, limitController.signal]),
            (id, waitSignal, except) => this.lifecycle.waitForJobsSettled(id, waitSignal, except),
          )
        } finally {
          const waitEndedAt = this.now()
          this.timer.clear(limitHandle)
          this.lifecycle.endQuietWait(sessionId, waitController, waitEndedAt)
          this.armIdleCheck()
        }
        if (this.closing || waitController.signal.aborted) return
        if (limitController.signal.aborted) {
          this.lifecycle.markQuietWaitAbandoned(sessionId)
          const preKill = runningJobs(this.getService, sessionId)
          let killed: KilledJobSummary[] = []
          try {
            killed = await killJobs(this.getService, sessionId, 'background-timeout')
          } catch {
            killed = preKill
          }
          if (this.closing || waitController.signal.aborted) return
          timeoutSummary = this.formatKilledJobsSummary(killed.length > 0 ? killed : preKill)
        } else if (!quiet) {
          return
        }
        const currentRun = this.store.work.sessionRun(sessionId)
        if (currentRun && currentRun.phase !== 'completed' && currentRun.phase !== 'failed' && currentRun.phase !== 'stopped') {
          await observeRun(this.store.work, this.runHost(), currentRun.id, this.now()).catch(error => {
            this.options.log?.(`dsh-dot: run ${currentRun.id} was not observed: ${messageOf(error)}`)
          })
        }
        if (this.closing || waitController.signal.aborted || this.isDot(sessionId) || !this.liveTask(sessionId)) return
      }
    }

    const reply = await this.host.latestReply(sessionId, 600).catch(() => undefined)
    if (this.closing) return
    const task = await this.store.apply({ type: 'turn-end', sessionId, at: this.now(), ...reply ? { note: reply } : {} }, this.pending.list())
    if (!task || task.status === 'archived') return
    const ownedNow = this.store.work.sessionRun(sessionId)
    const change = ownedNow ? this.store.work.change(ownedNow.changeId) : undefined
    const older = ownedNow && change && (ownedNow.inputRef !== change.currentInputRef || ownedNow.inputRevision !== change.currentRevision)
    const text = ownedNow
      ? `${ownedNow.changeId} ${ownedNow.id} input ${ownedNow.inputRef}@${ownedNow.inputRevision}${older ? ' (older input; it does not advance the current one)' : ''}: ${this.summaryClip(reply ?? '(no text)', sessionId)}${timeoutSummary}`
      : `"${task.title}" finished a turn: ${this.summaryClip(reply ?? '(no text)', sessionId)}`
    this.notify({ sessionId, kind: 'turn-end', text, at: this.now() })
  }

  /**
   * A clipped worker report or error is a summary, not a full read: when the
   * text outgrew the clip, point dot at the full report before she acts on it.
   */
  private summaryClip(text: string, sessionId: string): string {
    const clipped = clip(text, 400)
    if (text.replace(/\s+/g, ' ').trim().length <= 400) return clipped
    return `${clipped} [summary only; read the full report with ${TOOL.read} session_id=${sessionId} before acting on it]`
  }

  onError(sessionId: string, error: unknown): void {
    if (this.closing || this.isDot(sessionId)) return
    if (!this.liveTask(sessionId)) return
    const message = messageOf(error)
    void this.store.apply({ type: 'error', sessionId, at: this.now(), message }, this.pending.list())
    const owned = this.store.work.sessionRun(sessionId)
    const text = owned ? `${owned.changeId} ${owned.id} input ${owned.inputRef}@${owned.inputRevision}: ${this.summaryClip(message, sessionId)}` : this.summaryClip(message, sessionId)
    this.notify({ sessionId, kind: 'error', text, at: this.now() })
  }

  /**
   * Route one approval or question from another top-level session. dot itself
   * is skipped, and so are untracked sessions when the scope is `tracked` and
   * every request whose kind the settings leave to the host (`off`);
   * skipped requests reach their own answerer unchanged.
   */
  private approvalWorktree(input: { sessionId: string; cwd?: string; arguments?: string; viaSubagent?: boolean }): TaskIsolation | undefined {
    const run = this.store.work.sessionRun(input.sessionId)
    const isolation = run && this.store.work.change(run.changeId)?.isolation
    const dirs = approvalArgCwds(input.arguments, input.cwd ?? run?.cwd)
    return input.viaSubagent !== true && run?.access === 'write' && !runIsTerminal(run)
      && isolation?.kind === 'worktree' && isolation.state === 'active'
      && dirs !== null && [run.cwd, input.cwd ?? run.cwd, ...dirs].every(dir => relativePhysicalPath(isolation.worktree, dir) !== undefined)
      ? isolation : undefined
  }

  async verifiedPushBranch(input: { sessionId: string; toolName: string; arguments?: string; cwd?: string; viaSubagent?: boolean; signal?: AbortSignal }): Promise<string | undefined> {
    if (this.rules.approvals !== 'dot') return undefined
    const isolation = this.approvalWorktree(input)
    if (!isolation || effectiveGithubPollSettings(this.store.settings).hostname) return undefined
    const remote = taskPushRemote(input.toolName, input.arguments, isolation.branch)
    if (!remote) return undefined
    try {
      const baseCwd = input.cwd ?? this.store.work.sessionRun(input.sessionId)?.cwd
      const overrides = approvalArgCwds(input.arguments, baseCwd)
      if (overrides === null || overrides.length > 1) return undefined
      const cwd = overrides[0] ?? baseCwd
      if (!cwd) return undefined
      const worktreeRoot = physicalPath(isolation.worktree)
      const actualCwd = physicalPath(cwd)
      if (relativePhysicalPath(worktreeRoot, actualCwd) === undefined) return undefined
      const topLevel = await this.git()(['rev-parse', '--show-toplevel'], actualCwd)
      if (physicalPath(topLevel) !== worktreeRoot) return undefined
      const [urls, ref, tags, pushSubmodules, recurseSubmodules] = await Promise.all([
        this.git()(['remote', 'get-url', '--push', '--all', remote], actualCwd),
        this.git()(['symbolic-ref', 'HEAD'], actualCwd),
        this.git()(['config', '--type=bool', '--default', 'false', '--get', 'push.followTags'], actualCwd),
        this.git()(['config', '--default', 'false', '--get', 'push.recurseSubmodules'], actualCwd),
        this.git()(['config', '--type=bool', '--default', 'false', '--get', 'submodule.recurse'], actualCwd),
      ])
      const repo = githubRemoteRepo(urls)
      if (!repo || ref !== `refs/heads/${isolation.branch}` || tags === 'true'
        || !['false', 'no'].includes(pushSubmodules.toLowerCase()) || recurseSubmodules === 'true') return undefined
      const read = async (path: string, ...flags: string[]) => githubJson(await this.readGithub(JSON.stringify(['api', path, ...flags]), input.signal, 'github.com'))
      const root = `repos/${repo}`
      const [metadata, rules, blockedBranch] = await Promise.all([
        read(root, '--repo-fields', 'default_branch') as Promise<{ default_branch?: unknown } | undefined>,
        read(`${root}/rules/branches/${encodeURIComponent(isolation.branch)}`),
        read(`${root}/branches?protected=true&per_page=100`, '--protected-task-branch', isolation.branch),
      ])
      if (typeof metadata?.default_branch !== 'string' || metadata.default_branch === isolation.branch
        || !Array.isArray(rules) || rules.length !== 0 || blockedBranch !== false) return undefined
      return isolation.branch
    } catch { return undefined }
  }

  async verifyMergeTarget(input: { sessionId: string; toolName: string; arguments?: string; viaSubagent?: boolean; signal?: AbortSignal }): Promise<TaskMerge | undefined> {
    if (input.viaSubagent || this.rules.approvals !== 'dot' || effectiveGithubPollSettings(this.store.settings).hostname) return undefined
    const run = this.store.work.sessionRun(input.sessionId)
    const merge = run && !runIsTerminal(run) ? this.taskMerges.get(run.id) : undefined
    if (!merge || !isTaskMergeCommand(input.toolName, input.arguments, merge)) return undefined
    const signal = AbortSignal.any([AbortSignal.timeout(10_000), ...(input.signal ? [input.signal] : [])])
    try {
      const current = await verifyTaskMerge({ ...merge, read: argv => this.readGithub(JSON.stringify(argv), signal, 'github.com') })
      if (!signal.aborted && !('refusal' in current) && current.head === merge.head
        && current.base === merge.base && current.method === merge.method) return merge
    } catch { return undefined }
    return undefined
  }

  relayRequest(input: { kind: PendingKind; sessionId: string; subject: string; detail?: string; cwd?: string; questions?: readonly PendingQuestionItem[]; signal?: AbortSignal; toolName?: string; reason?: string; arguments?: string; viaSubagent?: boolean; verifiedPushBranch?: string; verifiedMergeTarget?: TaskMerge }): RelayOutcome {
    if (this.closing || this.isDot(input.sessionId) || !this.store.dotSessionId) return { decided: 'skip' }
    const tracked = this.liveTask(input.sessionId) !== undefined
    if (!tracked && this.rules.scope === 'tracked') return { decided: 'skip' }
    const task = this.store.task(input.sessionId)
    const route = routeRequest(this.rules, input.kind)
    if (route.action === 'skip' || route.action === 'deny') return { decided: route.action }
    const run = this.store.work.sessionRun(input.sessionId)
    const runChange = run ? this.store.work.change(run.changeId) : undefined
    // A git reset/clean is dot's call only when the requester's write run lives
    // inside its own active task worktree and the command points nowhere else.
    const isolation = this.approvalWorktree(input)
    const taskMerge = !input.viaSubagent && run && !runIsTerminal(run) ? this.taskMerges.get(run.id) : undefined
    const notice = input.kind === 'approval'
      ? approvalNotice({
          toolName: input.toolName ?? input.subject,
          ...(input.detail !== undefined ? { detail: input.detail } : {}),
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(input.arguments !== undefined ? { arguments: input.arguments } : {}),
          ...(input.viaSubagent ? { viaSubagent: true } : {}),
          ...(run?.access === 'read' ? { readOnly: true } : {}),
          ...(isolation ? { ownWorktree: true } : {}),
          ...(isolation && input.verifiedPushBranch === isolation.branch ? { pushBranch: isolation.branch } : {}),
          ...(taskMerge && taskMerge === input.verifiedMergeTarget ? { taskMerge } : {}),
          mcpServers: this.mcpServerNames(),
        })
      : undefined
    const detail = notice?.text ?? input.detail
    const humanRequired = notice?.forced === true
    const opened = this.pending.open({
      kind: input.kind,
      sessionId: input.sessionId,
      subject: input.subject,
      ...(detail !== undefined ? { detail } : {}),
      ...(input.questions !== undefined ? { questions: input.questions } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      ...(humanRequired ? { humanRequired: true } : {}),
      ...(notice?.truncated === true ? { truncated: true } : {}),
    })
    const where = task ? `task "${task.title}"` : `untracked session${input.cwd ? ` in ${input.cwd}` : ''}`
    const lines = [runChange ? `${opened.id} for task ${runChange.id} "${runChange.title}": ${input.kind} · "${input.subject}"` : `${opened.id} · ${input.kind} from ${where} · "${input.subject}"`]
    if (detail) lines.push(`  detail: ${notice ? detail : clip(detail, 600)}`)
    if (humanRequired && notice) lines.push(`  human-required: ${notice.reasons.join(', ')}; do not use dot_answer.`)
    if (notice && notice.cautions.length > 0) lines.push(`  caution: ${notice.cautions.join(', ')}; judge by authority and impact.`)
    if (notice?.truncated === true) lines.push(`  truncated: read the full arguments with ${TOOL.answerPending} action=read before allowing.`)
    if (input.kind === 'question' && route.action === 'human') lines.push('  The human must answer the original question in its session; do not use dot_answer.')
    for (const q of input.questions ?? []) {
      lines.push(`  [${q.id}] ${q.question}${q.options?.length ? ' options: ' + q.options.map(o => o.label).join(' | ') : ''}${q.multiSelect ? ' (multi)' : ''}`)
    }
    // Decisions live in the system prompt and agreements, never repeated in each notice.
    // An already-aborted request is not queued at all.
    if (this.pending.get(opened.id)) {
      if (input.kind === 'approval' && (input.arguments !== undefined || input.reason !== undefined || input.detail !== undefined)) {
        void this.saveApprovalDetail({
          requestId: opened.id,
          sessionId: input.sessionId,
          toolName: input.toolName ?? input.subject,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          ...(input.arguments !== undefined ? { arguments: input.arguments } : input.detail !== undefined ? { arguments: input.detail } : {}),
        }).catch(() => undefined)
      }
      this.emit({ event: DOT_TRACE.approvalOpened, message: `Opened ${input.kind} ${opened.id}.`, sessionId: input.sessionId, ...(run ? { changeId: run.changeId } : {}), data: { requestId: opened.id, kind: input.kind } })
      this.notify({ sessionId: input.sessionId, kind: input.kind, requestId: opened.id, text: lines.join('\n'), at: this.now(), display: {
        ...approvalDisplay(input.arguments),
        kind: input.kind, sessionId: input.sessionId, requestId: opened.id, subject: input.subject,
        ...(task?.title ? { taskTitle: task.title } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.viaSubagent ? { viaSubagent: true } : {}),
        ...(input.questions ? { questions: input.questions.map(question => ({ id: question.id, question: question.question, ...(question.options ? { options: question.options.map(option => option.label) } : {}), ...(question.multiSelect !== undefined ? { multiSelect: question.multiSelect } : {}) })) } : {}),
      } }, true)
    }
    return { decided: 'pending', ...opened }
  }

  notify(notice: Notice, urgent = false): void {
    notice = { ...notice, display: notice.display ?? {
      kind: notice.kind, sessionId: notice.sessionId, summary: notice.text,
      ...(notice.requestId ? { requestId: notice.requestId } : {}),
    } }
    const ownedRun = this.store.work.sessionRun(notice.sessionId)
    const ownedChange = ownedRun ? this.store.work.change(ownedRun.changeId) : undefined
    const prefixed = ownedChange && notice.kind !== 'approval' && notice.kind !== 'question'
      ? `task ${ownedChange.id} "${ownedChange.title}" (${ownedChange.control.toUpperCase()}): ${notice.text}`
      : notice.text
    const enriched = ownedChange ? { ...notice, changeId: ownedChange.id, text: prefixed } : notice
    const tier = eventTier(enriched.kind, this.store.task(enriched.sessionId)?.origin)
    if (tier === 'hold') {
      this.emit({ event: DOT_TRACE.noticeHeld, message: `Held a ${enriched.kind} notice.`, ...(enriched.changeId ? { changeId: enriched.changeId } : {}), sessionId: enriched.sessionId, data: { kind: enriched.kind } })
      this.batcher.hold(enriched)
    } else if (tier === 'wake') this.batcher.push(enriched, urgent, enriched.kind === 'approval' ? this.options.approvalGraceMs ?? APPROVAL_GRACE_MS : 0)
  }

  private emit(input: DotTraceInput): void {
    if (!this.options.trace) return
    emitDotTrace(this.options.trace, input)
  }

  /** Start background GitHub CLI polling when enabled; silently degrades if `gh` is unavailable. */
  startGithubPoll(): void {
    this.githubPoller.start()
  }

  pollGithubNow(): Promise<{ readonly ok: boolean; readonly events: number }> {
    return this.githubPoller.pollNow()
  }

  githubPollStatus(): GithubPollStatusView {
    return this.githubPoller.status()
  }

  testGithubPollConnection(override?: { readonly ghPath?: string; readonly hostname?: string; readonly repos?: readonly string[] }): Promise<GithubPollTestResult> {
    return this.githubPoller.testConnection(override)
  }

  readGithub(args: string | undefined, signal?: AbortSignal, hostname?: 'github.com'): Promise<string> {
    return this.githubPoller.readGithub(args, signal, hostname)
  }

  private async dispatchTaskMerge(changeId: string, args: Record<string, unknown>, origin?: RunOrigin): Promise<string> {
    const change = this.store.work.change(changeId)
    const isolation = change?.isolation
    const target = typeof args.ref === 'string' ? parseLinkRef(args.ref) : undefined
    const number = target?.number
    const link = target && this.store.link(taskLinkId(changeId, target))
    if (!change || change.control !== 'open' || isolation?.kind !== 'worktree' || isolation.state !== 'active' || !link || link.targetKind !== 'pr'
      || link.state !== 'open' || number === undefined || !Number.isSafeInteger(number) || number <= 0
      || !target || effectiveGithubPollSettings(this.store.settings).hostname) {
      throw new DotError('dot/invalid', 'Merge requires an open GitHub PR linked to an open task with an active worktree.')
    }
    const { repo } = target
    const limits = new Set(this.store.agreementEntries.flatMap(entry => {
      const match = /^merge_line_limit ([^\s]+) ([1-9]\d*)$/i.exec(entry.text.trim())
      return match?.[1]?.toLowerCase() === repo && Number.isSafeInteger(Number(match[2])) ? [Number(match[2])] : []
    }))
    if (limits.size > 1) throw new DotError('dot/invalid', 'Merge not dispatched: conflicting repository merge_line_limit agreements.')
    const lineLimit = limits.values().next().value ?? 200
    if (args.merge_line_limit !== undefined && args.merge_line_limit !== lineLimit) {
      throw new DotError('dot/invalid', 'Merge not dispatched: merge_line_limit must match the repository agreement or default (200).')
    }
    const signal = AbortSignal.timeout(30_000)
    const evidence = await verifyTaskMerge({ repo, number, branch: isolation.branch, lineLimit,
      read: argv => this.readGithub(JSON.stringify(argv), signal, 'github.com') })
    if ('refusal' in evidence) throw new DotError('dot/invalid', `Merge not dispatched: ${evidence.refusal}.`)
    const current = this.store.work.change(changeId)
    if (this.store.link(link.id)?.state !== 'open' || current?.isolation !== isolation
      || current.currentInputRef !== change.currentInputRef || current.control !== change.control) {
      throw new DotError('dot/invalid', 'Merge not dispatched: the task or PR link changed during verification.')
    }
    const merge = { repo, number, branch: isolation.branch, lineLimit, head: evidence.head, base: evidence.base, method: evidence.method }
    return this.startWorkSession({
      title: `Merge ${repo}#${number}`,
      taskId: changeId, access: 'write',
      instruction: `Immediately before merging, read the PR's baseRefName with gh pr view ${number} --repo github.com/${repo} --json baseRefName. It must still equal ${JSON.stringify(evidence.base)}; otherwise stop and report. Then run exactly this merge command: ${taskMergeCommand(merge)}. If it fails, stop and report the error; do not retry unpinned, bypass protection, or enable auto-merge. Report the PR URL and outcome.`,
      taskMerge: merge,
      ...(origin ? { origin } : {}),
    })
  }

  recordGithubEcho(repo: string, id: string, kind: 'issue_comment' | 'review_comment' | 'review'): Promise<void> {
    return this.githubPollCursorStore.recordEcho(repo, { id, kind, sentAt: this.now() }, this.now())
  }

  shouldAcceptWebhookDelivery(repo: string, receivedAt: number): boolean {
    const norm = normalizeGithubRepo(repo)
    if (!norm) return true
    const settings = effectiveGithubPollSettings(this.store.settings)
    if (settings.repos.includes(norm)) return false
    const state = this.githubPollCursorStore.getRepoState(norm)
    const handoffWatermark = deliveryHandoff(state, 'webhook')
    if (handoffWatermark !== undefined && receivedAt > 0 && receivedAt <= handoffWatermark) {
      return false
    }
    return true
  }

  private emitClosureResultNotice(
    change: ChangeRecord,
    detail: { readonly ref: string; readonly outcome: 'merged' | 'closed'; readonly title?: string; readonly url?: string; readonly at: number },
  ): void {
    const closureKey = `${change.id}:${detail.ref}:${detail.outcome}`
    if (this.emittedClosures.has(closureKey)) return
    this.emittedClosures.add(closureKey)
    const sessionId = this.store.dotSessionId ?? ''
    const urlPart = detail.url ? ` (${detail.url})` : ''
    const text = `PR ${detail.ref} was ${detail.outcome}${urlPart}; ready for closure acceptance check — inspect checks/evidence and close out with dot_task action=closeout.`
    this.notify({
      sessionId,
      kind: 'result',
      changeId: change.id,
      wakeKey: closureKey,
      at: detail.at,
      text,
      display: { kind: 'result', sessionId, taskTitle: change.title, subject: detail.ref, summary: text },
    })
    this.emit({
      event: DOT_TRACE.githubPollClosure,
      message: `PR ${detail.ref} ${detail.outcome} flagged ${change.id} for closure check.`,
      changeId: change.id,
      data: { ref: detail.ref, outcome: detail.outcome },
    })
  }

  /**
   * One external event for dot's inbox. Dedupe, subject coalescing and the
   * durable row all live in the ledger; this only queues the notice the
   * batcher will deliver. It never opens or resumes a session.
   */
  async submitInbox(input: InboxEventInput): Promise<InboxSubmitResult> {
    const isWebhookGithub = input.source === 'github' && input.originSource !== 'github-poll'
    const repo = input.source === 'github' ? (input.subject.split(/[#@:]/)[0] ?? '').trim().toLowerCase() : ''
    if (isWebhookGithub && repo && !this.shouldAcceptWebhookDelivery(repo, input.receivedAt || 0)) {
      return 'duplicate'
    }
    const done = await this.serial(async () => {
      const inFlight = (id: string) => this.noticeReads.carriesInbox(id)
      const preview = this.inbox.peek(input, this.now(), { inFlight })
      if (!preview.record) return preview
      // Link and closure updates land BEFORE the inbox record: a failing table
      // throws here, so a webhook retry finds no stored record and redoes them.
      await this.applyInboxLinks(preview.record)
      if (isWebhookGithub && repo) {
        const closureMatch = /^pull_request\.(merged|closed)$/.exec(input.type)
        const numMatch = /^([^#\s]+)#(\d+)$/.exec(input.subject)
        if (closureMatch && numMatch) {
          await observePullClosure({
            links: this.store.links,
            putLink: link => this.store.putLink(link),
            change: id => this.store.work.change(id),
            runsForChange: changeId => this.store.work.listRuns().filter(run => run.changeId === changeId),
            markClosureReady: (changeId, detail) => this.store.work.markClosureReady(changeId, detail),
            emitResultNotice: (change, detail) => this.emitClosureResultNotice(change, detail),
          }, {
            repo,
            number: Number(numMatch[2]),
            outcome: closureMatch[1] as 'merged' | 'closed',
            title: input.title,
            ...(input.url ? { url: input.url } : {}),
            at: input.receivedAt || this.now(),
            event: preview.record,
          })
        }
      }
      return this.inbox.submit(input, this.now(), { inFlight })
    })
    // queueInboxNotice itself skips a record that already has a queued notice.
    if (done.record) this.queueInboxNotice(done.record)
    if (done.record && isWebhookGithub && repo) {
      await this.githubPollCursorStore.recordDelivery(repo, 'webhook', input.receivedAt || this.now(), input.deliveryId, this.now())
    }
    return done.result
  }

  /** Fold one stored inbox record into every link its subject binds to. */
  private async applyInboxLinks(record: InboxRecord): Promise<void> {
    for (const link of this.store.links) {
      if (!linkMatchesSubject(link, record)) continue
      const next = applyLinkEvent(link, record, this.now())
      if (next) await this.store.putLink(next)
    }
  }

  /** A fresh link still learns from inbox rows stored before it existed (a pull_request event may predate the run report). */
  private learnFromStoredInbox(link: TaskLink): TaskLink {
    let next = link
    for (const record of inboxBackfillOrder(this.inbox.list())) {
      if (!linkMatchesSubject(next, record)) continue
      next = applyLinkEvent(next, record, this.now()) ?? next
    }
    return next
  }

  /**
   * The one trusted line an inbox notice earns per linked, still-open change.
   * It sits outside the untrusted fence so payload text cannot forge it, and
   * it is rebuilt at delivery so the shown task state is current.
   */
  private linkedTaskLines(record: InboxRecord): string[] {
    const seen = new Set<string>()
    const lines: string[] = []
    for (const link of this.store.links) {
      if (seen.has(link.changeId) || !linkMatchesSubject(link, record)) continue
      const change = this.store.work.change(link.changeId)
      if (!change) continue
      if (changeIsTerminal(change, this.store.work.listRuns().filter(run => run.changeId === change.id))) continue
      seen.add(change.id)
      const status = this.store.work.workView(change.id)?.status ?? 'waiting'
      const title = change.title.replace(/\s+/g, ' ').replace(/"/g, "'").trim()
      lines.push(`Linked task: ${change.id} "${title}" (${status})`)
    }
    return lines
  }

  private inboxNoticeFor(record: InboxRecord): { readonly text: string; readonly display: string } {
    const notice = inboxNotice(record)
    const trusted = record.source === 'github' ? [githubSenderLine(record)] : []
    const extraLines = [...trusted, ...this.linkedTaskLines(record)]
    if (extraLines.length === 0) return notice
    const extra = extraLines.map(line => `  ${line}`).join('\n')
    return { text: `${notice.text}\n${extra}`, display: `${notice.display}\n${extra}` }
  }

  /** PR/issue URLs quoted in a finished report become auto links on its change. */
  private autoLinkReport(changeId: string, report: string): void {
    for (const target of scanReportLinks(report)) {
      const link = this.learnFromStoredInbox(makeTaskLink(changeId, target, 'auto', this.now()))
      if (this.store.link(link.id)) continue
      void this.store.putLink(link).catch(() => undefined)
    }
  }

  flushNotices(): Promise<void> { return this.batcher.drain() }

  dispose(): Promise<void> {
    this.releaseChildSeals()
    if (this.disposal) return this.disposal
    this.closing = true
    this.githubPoller.dispose()
    this.lifecycle.abortAllQuietWaits(this.now(), 'dispose')
    this.lifecycle.dispose()
    this.ensureDotFailure = undefined
    this.selfDeployAbort.abort()
    this.noticeReads.clear()
    this.noticeReadScans.clear()
    this.batcher.dispose()
    this.idleChecker.cancel()
    this.cancelFakeRunningTimer()
    this.cancelKeepalive()
    if (this.usageHandle !== undefined) this.timer.clear(this.usageHandle)
    if (this.settlingTimer !== undefined) clearInterval(this.settlingTimer)
    this.settlingTimer = undefined
    this.settlingRetries.clear()
    this.reminders.dispose()
    this.updates.dispose()
    this.pending.dispose()
    this.disposal = (async () => {
      await this.selfDeployChain
      await this.reflection.dispose()
      await this.lane
      await Promise.allSettled([...this.inFlight])
      await this.ensuring?.catch(() => undefined)
      await this.usagePass
      await this.knowledgeLane
      await this.store.flush()
    })()
    return this.disposal
  }

  /** Due reminders reach the segment dot is in now, whichever one they were set in. */
  private async remind(text: string): Promise<void> {
    return this.serial(async () => {
      const dot = await this.ready()
      const notices = this.liveNotices(this.batcher.take())
      const settingsUpdate = this.settingsUpdateForDelivery(dot)
      const message = [
        settingsUpdate?.block ?? '',
        text,
        notices.length > 0 ? this.formatQueuedNotices(notices) : '',
      ].filter(Boolean).join('\n\n')
      const reminder = parseNotice(text)
      const display = formatNoticeDisplay(notices)
      const batch = notices.length ? this.makeNoticeBatch(dot, 'remind', notices) : undefined
      if (batch) this.noticeReads.register(batch)
      const previousOrigin = this.turnOrigin
      this.turnOrigin = Object.freeze({ sessionId: dot, origin: this.inboxTurnOrigin(notices) })
      try { await this.host.relay(dot, dot, message, undefined, undefined, { ...reminder, entries: [...reminder.entries, ...display.entries] }, batch ? { id: batch.id, refs: batch.refs } : undefined) } catch (error) {
        if (batch) this.noticeReads.delete(batch.id)
        this.turnOrigin = previousOrigin
        this.batcher.requeueCarried(this.liveNotices(notices))
        throw error
      }
      if (settingsUpdate) await this.acknowledgeSettingsUpdate(settingsUpdate)
      this.recoverInbox()
    })
  }

  private async deliver(items: readonly Notice[]): Promise<void> {
    if (!this.store.dotSessionId) return
    const initial = this.liveNotices(items)
    if (initial.length < items.length) this.emit({ event: DOT_TRACE.noticeSuppressed, message: 'A notice was not delivered.', data: { reason: 'grace', dropped: items.length - initial.length } })
    if (initial.length === 0) return
    await this.serial(async () => {
      if (this.liveNotices(initial).length === 0) return
      const dot = await this.ready()
      const live = this.liveNotices(initial)
      if (live.length === 0) return
      if (this.host.isRunning(dot)) throw new Error('dot is running')
      const previousOrigin = this.turnOrigin
      this.turnOrigin = Object.freeze({ sessionId: dot, origin: this.inboxTurnOrigin(live) })
      const settingsUpdate = this.settingsUpdateForDelivery(dot)
      const message = [settingsUpdate?.block ?? '', this.formatQueuedNotices(live)].filter(Boolean).join('\n\n')
      const batch = this.makeNoticeBatch(dot, 'relay', live)
      if (batch) this.noticeReads.register(batch)
      try {
        await this.host.relay(dot, live[0]!.sessionId, message, undefined, undefined, formatNoticeDisplay(live), batch ? { id: batch.id, refs: batch.refs } : undefined)
      } catch (error) {
        if (batch) this.noticeReads.delete(batch.id)
        this.turnOrigin = previousOrigin
        throw error
      }
      if (settingsUpdate) await this.acknowledgeSettingsUpdate(settingsUpdate)
      // Inbox records skipped by the per-batch cap get queued for the next flush.
      this.recoverInbox()
      this.emit({ event: DOT_TRACE.noticeDelivered, message: `Delivered ${live.length} notice(s).`, sessionId: dot, data: { count: live.length, kinds: live.map(item => item.kind).join(',') } })
    })
  }

  /** The provenance tool calls inherit: only while the turn it belongs to is still dot's live session. */
  private currentTurnOrigin(): RunOrigin {
    const current = this.turnOrigin
    return (current !== undefined && current.sessionId === this.store.dotSessionId ? current.origin : undefined) ?? DEFAULT_RUN_ORIGIN
  }

  private inboxTurnOrigin(items: readonly Notice[]): RunOrigin | undefined {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!
      if (item.kind !== 'inbox' || !item.wakeKey) continue
      const record = this.inbox.get(item.wakeKey)
      if (!record) continue
      if (record.originSource === 'github-poll' || record.originSource === 'inbox-github') {
        return {
          strength: 'explicit',
          source: record.originSource,
          ...(record.actor ? { sender: record.actor } : {}),
        }
      }
      if (record.source === 'github') {
        const isPoll = record.deliveryIds.some(id => id.startsWith('gh-poll:'))
        return {
          strength: 'explicit',
          source: isPoll ? 'github-poll' : 'inbox-github',
          ...(record.actor ? { sender: record.actor } : {}),
        }
      }
    }
    return undefined
  }

  private formatQueuedNotices(items: readonly Notice[]): string {
    return formatNotices(items)
  }

  private liveNotices(items: readonly Notice[]): Notice[] {
    const live: Notice[] = []
    const inboxSeen = new Set<string>()
    let inboxKept = 0
    for (const item of items) {
      if (item.requestId !== undefined && this.pending.get(item.requestId) === undefined) continue
      if (item.kind === 'inbox') {
        // Recovery can queue a second notice for one pending record; first copy wins.
        if (item.wakeKey !== undefined) {
          if (inboxSeen.has(item.wakeKey)) continue
          inboxSeen.add(item.wakeKey)
        }
        // The notice text is rebuilt here so a merged record shows its latest event.
        const record = item.wakeKey === undefined ? undefined : this.inbox.get(item.wakeKey)
        // Skipped records stay pending and are re-queued after this batch lands.
        if (record === undefined || record.status !== 'pending' || inboxKept >= INBOX_NOTICES_PER_DELIVERY) continue
        inboxKept += 1
        const sessionId = this.store.dotSessionId ?? item.sessionId
        const notice = this.inboxNoticeFor(record)
        live.push({ ...item, sessionId, text: notice.text, display: { kind: 'inbox', sessionId, summary: notice.display } })
        continue
      }
      live.push(item)
    }
    return live
  }

  /** Deliveries and segment changes run one at a time, so a message never lands in a segment that is being left. */
  private track<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new DotError('dot/disposed', 'dot is shutting down'))
    if (this.resetting) return Promise.reject(new DotError('dot/reset-busy', 'factory reset is in progress'))
    const run = Promise.resolve().then(() => { this.assertOpen(); return work() })
    this.inFlight.add(run)
    void run.then(() => this.inFlight.delete(run), () => this.inFlight.delete(run))
    return run
  }

  /** MCP credential writes are tracked like any other operation: a reset drains in-flight writes and refuses new ones with `dot/reset-busy`. */
  withMcpCredentialWrite<T>(work: () => Promise<T>): Promise<T> { return this.track(work) }

  private assertOpen(): void {
    if (this.closing) throw new DotError('dot/disposed', 'dot is shutting down')
  }

  createWorkChange(input: Parameters<DotStore['work']['createChange']>[0]) { return this.store.work.createChange(input) }
  reviseWorkChange(changeId: string, patch: Parameters<DotStore['work']['reviseChange']>[1]) { return this.store.work.reviseChange(changeId, patch) }
  reserveWorkRun(input: Parameters<DotStore['work']['reserveRun']>[0]) { return this.store.work.reserveRun(input) }
  publishWorkBaseline(runId: string, expectedRevision: number, artifactRef: string, at?: number) {
    return this.store.work.publishBaseline(runId, expectedRevision, artifactRef, at ?? this.now(), run => this.confirmBaseline(run, artifactRef))
  }

  /**
   * Host calls stay off the service lane. The work book locks only the record
   * commit; a lost receipt or a stop that is still settling does not block
   * unrelated changes.
   */
  private runHost(runId?: string, mode: 'mutate' | 'verify' = 'mutate', overridePermission?: TaskPermission) {
    const run = runId ? this.store.work.run(runId) : undefined
    const pinned = overridePermission ?? run?.taskPermission
    if (mode === 'verify') {
      if (pinned) return bindRunSession(this.host, pinned, { verifyOnly: true, pinned: true })
      return bindRunSession(this.host, this.store.settings.taskPermission, { verifyOnly: true })
    }
    return bindRunSession(this.host, pinned ?? this.store.settings.taskPermission)
  }

  /** Permission Dorothy intends on this session's run (`'read-only'` for read-only runs), if any. */
  runTaskPermission(sessionId: string): IntendedRunPermission | undefined {
    const run = this.store.work.sessionRun(sessionId)
    if (!run) return undefined
    if (run.access === 'read' || run.kind === 'review' || !scopeWrites(run.writeScope)) return 'read-only'
    return run.taskPermission
  }

  launchWorkRun(runId: string, text: string, preset?: string, model?: { readonly provider: string; readonly model: string }) {
    return this.launchAndRemember(runId, text, preset, model)
  }

  private effectiveWritePermission(requested: TaskPermission = this.store.settings.taskPermission): TaskPermission {
    const resolved = this.host.effectiveTaskPermission?.(requested)
    return resolved === 'workspace-write' || resolved === 'danger-full-access' || resolved === 'safe-auto' || resolved === 'auto'
      ? resolved
      : requested
  }

  private async launchAndRemember(runId: string, text: string, preset?: string, model?: { readonly provider: string; readonly model: string }) {
    const existing = this.store.work.run(runId)
    const isWrite = existing !== undefined && (existing.access === 'write' || (existing.access === undefined && existing.kind !== 'review' && scopeWrites(existing.writeScope)))
    const targetPermission = isWrite
      ? existing.taskPermission ?? this.effectiveWritePermission(this.store.settings.taskPermission)
      : undefined
    if (isWrite && existing.phase === 'reserved') this.checkWriteScopeLinks(existing.workspaceRoot, existing.writeScope)
    const launched = await launchReservedRun(
      this.store.work,
      this.runHost(runId, 'mutate', targetPermission),
      runId,
      text,
      preset,
      model,
      async () => {
        if (targetPermission) await this.store.work.pinTaskPermission(runId, targetPermission)
        await this.rememberRun(runId)
      },
    )
    if (launched.ok) {
      if (targetPermission) await this.store.work.pinTaskPermission(runId, targetPermission)
      await this.rememberRun(runId)
    }
    return launched
  }

  /** The existing ledger is how a run session is owned, notified and approved. It does not create a board row of its own. */
  private async rememberRun(runId: string): Promise<void> {
    const run = this.store.work.run(runId)
    const sessionId = run?.sessionId
    if (!run || !sessionId || run.creation !== 'confirmed' || sessionId !== run.requestedSessionId) return
    const change = this.store.work.change(run.changeId)
    await this.store.track({
      sessionId, origin: 'started',
      title: change ? runTitle(change.title, `${run.changeId}/${run.id}`) : run.id,
      goal: `${run.changeId} ${run.id} input ${run.inputRef}@${run.inputRevision}`,
      cwd: onDiskPath(run.cwd), at: this.now(),
    })
  }
  supplementWorkRun(runId: string, text: string, senderId: string, expected: { readonly inputRef: string; readonly inputRevision: number }) {
    const run = this.store.work.run(runId)
    this.abortQuietWait(run?.sessionId ?? run?.requestedSessionId, 'supplement', true)
    return supplementRun(this.store.work, this.runHost(runId, 'verify'), runId, text, senderId, this.now(), expected)
  }

  /** One context delivery on the named run. The work book keeps the input, the sender and any unconfirmed delivery. */
  private async supplementFromTool(args: Record<string, unknown>): Promise<string> {
    const text = typeof args.message === 'string' ? args.message : ''
    const runId = typeof args.run_id === 'string' ? args.run_id : ''
    const sole = this.soleInput(this.store.work.run(runId)?.changeId)
    const inputRef = typeof args.expected_input_ref === 'string' && args.expected_input_ref ? args.expected_input_ref : sole?.inputRef ?? ''
    const inputRevision = typeof args.expected_input_revision === 'number' ? args.expected_input_revision : sole?.inputRevision
    if (!runId || !text.trim() || !inputRef || inputRevision === undefined || !Number.isInteger(inputRevision)) {
      throw new DotError('dot/invalid', 'supplement requires run_id, message, expected_input_ref and expected_input_revision')
    }
    const namedChange = typeof args.task_id === 'string' ? args.task_id : ''
    const current = this.store.work.run(runId)
    if (namedChange && current && namedChange !== current.changeId) throw new DotError('dot/invalid', `${runId} is not a run of ${namedChange}`)
    const senderId = this.store.dotSessionId
    if (!senderId) throw new DotError('dot/not-ready', 'your conversation is not ready yet')
    const rendered = renderSupplement({
      changeId: current?.changeId ?? namedChange,
      inputRef, inputRevision, runId, message: text,
    })
    const sent = await this.supplementWorkRun(runId, rendered, senderId, { inputRef, inputRevision })
    if (!sent.ok) throw new DotError(sent.code === 'unknown' ? 'dot/unknown' : sent.code === 'stale' ? 'dot/stale' : 'dot/invalid', sent.message)
    const delivery = [...(this.store.work.run(runId)?.deliveries ?? [])].reverse().find(item => item.kind !== 'initial' && item.contentRef === rendered && item.source === senderId)
    return `supplemented ${runId} delivery ${delivery?.id ?? 'recorded'} ${delivery?.status ?? sent.phase} for ${inputRef}@${inputRevision}`
  }
  async cancelWorkChange(changeId: string) {
    for (const run of this.store.work.listRuns()) {
      if (run.changeId === changeId && !['completed', 'failed', 'stopped'].includes(run.phase)) {
        this.abortQuietWait(run.sessionId ?? run.requestedSessionId, 'cancel', true)
      }
    }
    const result = await cancelWork(this.store.work, this.runHost(), changeId, this.now())
    if (result.ok) {
      for (const run of result.runs) this.taskMerges.delete(run.id)
      const isolation = this.store.work.change(changeId)?.isolation
      if (isolation?.kind === 'worktree') {
        await removeTaskWorktree({ repoRoot: isolation.repoRoot, worktree: isolation.worktree, branch: isolation.branch, baseSha: isolation.baseSha }, this.git()).catch(() => undefined)
      }
    }
    return result
  }
  async finishWorkRun(runId: string, phase: 'completed' | 'failed') {
    const run = this.store.work.run(runId)
    this.abortQuietWait(run?.sessionId ?? run?.requestedSessionId, 'finish', true)
    const finished = await finishWork(this.store.work, this.runHost(), runId, phase, this.now())
    if (finished.ok) {
      this.taskMerges.delete(runId)
      await this.captureRunReport(runId)
    }
    return finished
  }
  observeWorkRun(runId: string) {
    return observeRun(this.store.work, this.runHost(), runId, this.now())
  }
  reconcileWorkRun(runId: string) {
    return reconcileRun(this.store.work, this.runHost(), runId, this.now())
  }
  workBoard(changeId: string) {
    const item = this.store.work.workView(changeId)
    return item ? this.withRetryStatus(item) : undefined
  }
  /** Board-projection rows for work.list: the same view plus link chips the board shows. */
  workList() {
    return this.store.work.listChanges()
      .map(change => this.store.workViewWithLinks(change.id))
      .filter((row): row is NonNullable<typeof row> => row !== undefined)
      .map(item => this.withRetryStatus(item))
  }
  recordWorkVerification(changeId: string, checks: Parameters<DotStore['work']['recordVerification']>[1], runIds: readonly string[], detail?: Parameters<DotStore['work']['recordVerification']>[4]) {
    return this.store.work.recordVerification(changeId, checks, runIds, this.now(), detail)
  }
  acceptWork(changeId: string, verificationId: string, expectedInputRef: string, expectedSubjectKey: string, source = 'user', human?: { readonly expectedInputRevision: number; readonly expectedVerificationId: string }) {
    return this.store.work.accept(changeId, verificationId, expectedInputRef, expectedSubjectKey, source, this.now(), human, this.subjectLook(),
      (change, subject) => this.freezeWorktreeDelivery(change, subject))
  }

  private async freezeWorktreeDelivery(change: ChangeRecord, subject: DeliverySubject): Promise<{ readonly commitSha: string } | WorkRefusal> {
    const isolation = change.isolation!
    const git = this.git()
    try {
      // The stored cwd is case-folded on Windows; Git pathspecs need the on-disk spelling.
      const inside = relative(realpathSync.native(isolation.worktree), realpathSync.native(subject.workspaceRoot))
      if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
        return { ok: false, code: 'baseline', message: 'the delivery is outside its task worktree' }
      }
      const prefix = inside === '' ? '' : `${inside.split(sep).join('/')}/`
      const legacy = this.legacyDeliveryPrior(change, subject)
      const manifest = readManifest(join(this.options.homeDir, 'artifacts', subject.artifactRef))
      const files = subject.changes.map(row => ({
        ...row, path: legacy && row.kind === 'deleted' ? row.path : `${prefix}${row.path}`,
        snapshotPath: row.path,
        node: manifest.saved.find(entry => foldRel(entry.path) === foldRel(row.path))?.node,
      }))
      const committed = await commitDelivery({
        worktree: isolation.worktree, files, baseSha: isolation.baseSha, branch: isolation.branch,
        snapshot: { root: subject.workspaceRoot, filter: snapshotFilter({
          ignored: manifest.gitIgnored, protected: manifest.gitProtected, openDirs: manifest.gitOpenDirs,
        }) },
        message: `${change.title}\n\nDorothy task ${change.id}`,
      }, git)
      if (!committed.ok) return { ok: false, code: 'baseline', message: committed.message }
      await git(['update-ref', deliveryRef(isolation.branch), committed.commitSha], isolation.repoRoot)
      return { commitSha: committed.commitSha }
    } catch (error) {
      return { ok: false, code: 'baseline', message: `commit in the task worktree failed: ${messageOf(error)}` }
    }
  }

  private async dropDeliveryRef(isolation: TaskIsolation, commitSha = isolation.commitSha): Promise<void> {
    if (commitSha) await this.git()(['update-ref', '-d', deliveryRef(isolation.branch), commitSha], isolation.repoRoot).catch(() => undefined)
  }
  async rejectWork(changeId: string, reviewRunId: string, expectedInputRevision: number) {
    const change = this.store.work.change(changeId)
    if (!change) return { ok: false as const, code: 'missing' as const, message: `unknown change ${changeId}` }
    if (change.closeout) return { ok: false as const, code: 'closed' as const, message: `${changeId} is already closed out` }
    if (expectedInputRevision !== change.currentRevision) return { ok: false as const, code: 'stale' as const, message: 'the rejection is for an older version' }
    const review = this.store.work.run(reviewRunId)
    if (!review || review.changeId !== changeId || review.kind !== 'review') return { ok: false as const, code: 'missing' as const, message: `unknown review ${reviewRunId}` }
    const held = await this.holdWorkReview(reviewRunId)
    if (!('id' in held)) return held
    return this.store.work.reopenAfterReview(changeId, reviewRunId, this.now(), expectedInputRevision)
  }
  resumeWorkCloseout(changeId: string) { return this.store.work.resumeCloseout(changeId, this.now()) }

  /** Human-initiated escape hatch for a cancelled Change whose runs are wedged in settling/unknown/rejected. */
  async forceReleaseWork(changeId: string) {
    // Refuse before touching the host: a release that is going to be rejected must
    // not stop the sessions an open change is still working in.
    const change = this.store.work.change(changeId)
    if (!change) return { ok: false as const, code: 'missing' as const, message: `unknown change ${changeId}` }
    if (change.control !== 'cancelled') {
      return { ok: false as const, code: 'invalid' as const, message: `cancel ${changeId} before force-releasing its runs` }
    }
    const runs = this.store.work.listRuns().filter(run => run.changeId === changeId && !['completed', 'failed', 'stopped'].includes(run.phase))
    for (const run of runs) {
      this.abortQuietWait(run.sessionId ?? run.requestedSessionId, 'force-release', true)
      if (run.creation === 'confirmed' && run.sessionId) {
        try { await this.runHost().stop(run.sessionId) } catch { /* best-effort before local lock release */ }
      }
    }
    return this.store.work.forceReleaseChange(changeId, this.now())
  }

  /**
   * Human-only integration of an accepted isolated change. Merging writes to
   * the human's checkout, so this is reachable only from the panel RPC — never
   * through a dot tool action, and accepting a delivery does not imply it.
   */
  async integrateWork(changeId: string, mode: 'merge' | 'keep' | 'discard'): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: 'missing' | 'invalid' | 'conflict' | 'failed'; readonly message: string; readonly conflicts?: readonly string[] }> {
    const change = this.store.work.change(changeId)
    if (!change) return { ok: false, code: 'missing', message: `unknown change ${changeId}` }
    const isolation = change.isolation
    if (isolation?.kind !== 'worktree') return { ok: false, code: 'invalid', message: `${changeId} is not an isolated change` }
    if (isolation.state !== 'active') return { ok: false, code: 'invalid', message: `${changeId} was already ${isolation.state}` }
    if (mode === 'merge' && isolation.base !== undefined) return { ok: false, code: 'invalid', message: `${changeId} was cut from ${isolation.base.ref}, not your checkout; keep the branch and integrate it yourself` }
    const view = this.store.work.workView(changeId)
    if (!change.closeout || view?.status !== 'done') return { ok: false, code: 'invalid', message: `${changeId} is not accepted yet` }
    const git = this.git()
    const mark = (patch: Partial<Omit<TaskIsolation, 'kind' | 'repoRoot' | 'worktree' | 'branch' | 'baseSha'>> & { commitSha?: string }) =>
      this.store.work.updateIsolation(changeId, patch, this.now())
    if (mode === 'discard') {
      await removeTaskWorktree({ repoRoot: isolation.repoRoot, worktree: isolation.worktree, branch: isolation.branch, force: true }, git)
      await mark({ state: 'discarded' })
      await this.dropDeliveryRef(isolation)
      return this.integrated(change, `discarded ${isolation.branch}`)
    }
    let commitSha = isolation.commitSha
    if (!commitSha) {
      const subject = this.store.work.verification(change.closeout.verificationId)?.subject
      if (!subject) return { ok: false, code: 'invalid', message: `${changeId} has no delivery subject to integrate` }
      const frozen = await this.freezeWorktreeDelivery(change, subject)
      if ('ok' in frozen) return { ok: false, code: 'failed', message: frozen.message }
      commitSha = frozen.commitSha
      const pinned = await mark({ commitSha })
      if (!pinned.ok) return { ok: false, code: 'failed', message: pinned.message }
    }
    if (mode === 'keep') {
      const tip = await git(['rev-parse', '--verify', `refs/heads/${isolation.branch}`], isolation.repoRoot).catch(() => undefined)
      if (tip !== commitSha) return { ok: false, code: 'failed', message: `branch ${isolation.branch} no longer points to accepted commit ${commitSha}` }
      const kept = await mark({ state: 'committed' })
      if (!kept.ok) return { ok: false, code: 'failed', message: kept.message }
      const removed = await removeCleanDeliveryWorktree(isolation.repoRoot, isolation.worktree, isolation.branch, commitSha, git)
      await this.dropDeliveryRef(isolation, commitSha)
      return this.integrated(change, `kept branch ${isolation.branch}${removed ? '; the worktree directory was removed' : '; the worktree was left untouched'}`)
    }
    let paths: Awaited<ReturnType<typeof committedDeliveryPaths>>
    try {
      paths = await committedDeliveryPaths(isolation.repoRoot, isolation.baseSha, commitSha, git)
    } catch (error) {
      return { ok: false, code: 'failed', message: `could not read accepted commit ${commitSha}: ${messageOf(error)}` }
    }
    const merged = await mergeInto({ repoRoot: isolation.repoRoot, branch: isolation.branch, commitSha, ...paths }, git)
    if (!merged.ok) {
      return { ok: false, code: merged.conflicts ? 'conflict' : 'invalid', message: merged.message ?? 'merge failed', ...(merged.conflicts ? { conflicts: merged.conflicts } : {}) }
    }
    const marked = await mark({ state: 'merged', ...(merged.mergedInto ? { mergedInto: merged.mergedInto } : {}) })
    if (!marked.ok) return { ok: false, code: 'failed', message: marked.message }
    const removed = await removeCleanDeliveryWorktree(isolation.repoRoot, isolation.worktree, isolation.branch, commitSha, git)
    if (removed) await git(['branch', '-d', isolation.branch], isolation.repoRoot).catch(() => undefined)
    await this.dropDeliveryRef(isolation, commitSha)
    let deploySha = commitSha
    try {
      const head = await git(['rev-parse', 'HEAD'], isolation.repoRoot)
      if (head) deploySha = head
    } catch { /* keep the worktree commit when HEAD cannot be read */ }
    const deploying = this.queueSelfDeploy(isolation, deploySha, change)
    return this.integrated(change, `merged ${isolation.branch} into ${merged.mergedInto}${removed ? '' : '; the worktree was left untouched'}${deploying ? '; dot is rebuilding in the background, a notice follows when it finishes' : ''}`)
  }

  /**
   * A merge landing in dot's own linked checkout is a self-upgrade. The build
   * can take minutes, so it must not hold the panel's work.integrate RPC: the
   * merge answers at once and the deploy runs behind selfDeployChain — one at
   * a time, so two merges never build concurrently — reporting its outcome to
   * dot's session through the same held-notice path integrated() uses.
   */
  private selfDeployChain: Promise<void> = Promise.resolve()
  private selfDeployPending = 0
  private selfDeployAbort = new AbortController()

  /** Specs await queued self-upgrade deploys here; production never waits on them. */
  selfDeploysSettled(): Promise<void> { return this.selfDeployChain }

  private queueSelfDeploy(isolation: TaskIsolation, commitSha: string | undefined, change: ChangeRecord): boolean {
    const self = this.options.selfInstall
    if (self?.mode !== 'linked' || !this.sameRealPath(isolation.repoRoot, self.root)) return false
    if (this.closing || this.resetting || this.selfDeployAbort.signal.aborted) return false
    const root = self.root
    const sha = commitSha ?? isolation.baseSha
    const signal = this.selfDeployAbort.signal
    this.selfDeployPending += 1
    this.selfDeployChain = this.selfDeployChain.then(async () => {
      if (this.closing || signal.aborted) return
      const text = await this.deploySelfBuild(root, sha, signal)
      if (text === undefined) return
      const dot = this.store.dotSessionId
      if (dot) this.notify({ sessionId: dot, kind: 'turn-end', text: `Isolated task ${change.id} "${change.title}": ${text}.`, at: this.now() })
    }).catch(error => this.options.log?.(`dsh-dot: self-upgrade deploy failed: ${messageOf(error)}`))
      .finally(() => { this.selfDeployPending = Math.max(0, this.selfDeployPending - 1) })
    return true
  }

  /**
   * Back the deployed lib up, rebuild it in place and roll the backup back on
   * a failed build. A dirty live checkout ships whatever is uncommitted, so it
   * is never built — the human commits or stashes first. The persisted marker
   * lets the next start report whether the running bundle is the deployed one;
   * lastBackup (the lib copy itself) stays for the panel's restore hint.
   */
  private async deploySelfBuild(root: string, sha: string, signal?: AbortSignal): Promise<string | undefined> {
    // `git diff --quiet HEAD` semantics: staged or unstaged tracked changes
    // count as dirty; untracked files and the gitignored lib/ do not.
    if (signal?.aborted) return undefined
    const dirty = await this.git()(['diff', '--quiet', 'HEAD'], root).then(() => false, () => true)
    if (dirty) {
      return `merged, but dot was not rebuilt because ${root} has uncommitted tracked changes that would ship in the build. Commit or stash them, run pnpm build there, then restart DeepSeek Harness.`
    }
    const backupDir = join(this.options.homeDir, 'self-upgrade', `${Math.floor(this.now())}-${sha.slice(0, 8)}`)
    try {
      cpSync(join(root, 'lib'), join(backupDir, 'lib'), { recursive: true })
    } catch (error) {
      return `merged, but the previous lib could not be backed up so dot was not rebuilt: ${messageOf(error)}`
    }
    try {
      writeSelfUpgradeJournal(this.options.homeDir, {
        version: 1,
        phase: 'building',
        root,
        backupDir,
        lib: join(backupDir, 'lib'),
        startedAt: this.now(),
        sha,
      })
    } catch (error) {
      return `merged, but the self-upgrade transaction journal could not be written so dot was not rebuilt: ${messageOf(error)}`
    }
    const build = await (this.options.selfBuild ?? defaultSelfBuild)(root, signal).catch(error => ({ ok: false as const, output: messageOf(error) }))
    if (!build.ok) {
      const restored = restoreSelfUpgradeLib({
        version: 1,
        phase: 'building',
        root,
        backupDir,
        lib: join(backupDir, 'lib'),
        startedAt: this.now(),
        sha,
      })
      if (!restored.ok) {
        return `merged, but the rebuild failed and the previous lib could not be restored and verified from ${join(backupDir, 'lib')}: ${restored.error}. The transaction journal and backup are preserved for the next start. Build output: ${build.output}`
      }
      try {
        clearSelfUpgradeJournal(this.options.homeDir)
      } catch (error) {
        return `merged, but the rebuild failed and the previous lib was restored; however the transaction journal could not be cleared: ${messageOf(error)}. Remove ${join(this.options.homeDir, 'self-upgrade', 'pending.json')} after checking the restore. Build output: ${build.output}`
      }
      try { rmSync(backupDir, { recursive: true, force: true }) } catch { /* best-effort drop of the failed attempt */ }
      return `merged, but the rebuild failed and the previous lib was restored from ${join(backupDir, 'lib')}. Build output: ${build.output}`
    }
    try {
      clearSelfUpgradeJournal(this.options.homeDir)
    } catch (error) {
      return `merged and dot was rebuilt, but the transaction journal could not be cleared: ${messageOf(error)}. The completed build is left in place; remove ${join(this.options.homeDir, 'self-upgrade', 'pending.json')} before restarting or recovery will restore the pre-build backup.`
    }
    const markerFailures: string[] = []
    try {
      await this.store.setSelfUpgrade({ at: this.now(), commitSha: sha, backupDir, libHash: libHashOf(root) ?? '' })
    } catch (error) {
      markerFailures.push(`selfUpgrade marker: ${messageOf(error)}`)
    }
    try {
      await this.store.setSelfBackup({ dir: join(backupDir, 'lib'), lib: join(root, 'lib') })
    } catch (error) {
      markerFailures.push(`selfBackup marker: ${messageOf(error)}`)
    }
    this.pruneSelfUpgradeBackups()
    if (markerFailures.length > 0) {
      const detail = markerFailures.join('; ')
      this.options.log?.(`dsh-dot: self-upgrade build completed but announcement bookkeeping failed: ${detail}`)
      return `merged and dot was rebuilt, but the upgrade bookkeeping could not be persisted (${detail}). The completed build is left in place and the previous lib is kept at ${join(backupDir, 'lib')}. Restart DeepSeek Harness to load it.`
    }
    return `merged and dot was rebuilt; the previous lib is kept at ${join(backupDir, 'lib')}. Restart DeepSeek Harness to load it.`
  }

  private sameRealPath(left: string, right: string): boolean {
    try {
      return physicalPath(left) === physicalPath(right)
    } catch {
      return false
    }
  }

  /** Keep only the newest backup directories under `<homeDir>/self-upgrade`. */
  private pruneSelfUpgradeBackups(keep = 3): void {
    const root = join(this.options.homeDir, 'self-upgrade')
    const protectedDir = this.store.selfBackup?.dir ? dirname(this.store.selfBackup.dir) : undefined
    try {
      const rows = readdirSync(root, { withFileTypes: true })
        .filter(row => row.isDirectory())
        .map(row => ({ path: join(root, row.name), at: statSync(join(root, row.name)).mtimeMs }))
        .sort((a, b) => b.at - a.at)
      for (const row of rows.slice(keep)) {
        if (protectedDir && canonicalPath(row.path) === canonicalPath(protectedDir)) continue
        rmSync(row.path, { recursive: true, force: true })
      }
    } catch { /* pruning is best effort */ }
  }

  /** The integration result reaches dot as a held notice; the board row shows the same state. */
  private integrated(change: ChangeRecord, text: string): { readonly ok: true; readonly text: string } {
    if (this.store.dotSessionId) {
      this.notify({ sessionId: this.store.dotSessionId, kind: 'turn-end', text: `Isolated task ${change.id} "${change.title}": ${text}.`, at: this.now() })
    }
    return { ok: true, text }
  }

  private async pruneWorkArtifactsIfNeeded(maxKeep?: number): Promise<void> {
    try {
      // The runs of a pruned change are deleted and their sessions' events are
      // lost; capture their cost first. This cannot happen inside the prune
      // callback: it holds the book's exclusive lane, which recordRunUsage
      // also needs.
      const runs = this.store.work.listRuns()
      const terminal = this.store.work.listChanges()
        .filter(change => changeIsTerminal(change, runs.filter(run => run.changeId === change.id)))
        .sort((a, b) => a.updatedAt - b.updatedAt || Number(a.id.slice(2)) - Number(b.id.slice(2)))
      const excess = Math.max(0, terminal.length - Math.max(1, maxKeep ?? MAX_COMPLETED_CHANGES))
      for (const change of terminal.slice(0, excess)) {
        for (const run of runs.filter(row => row.changeId === change.id)) await this.captureRunUsageFor(run.id)
      }
      const { prunedChanges, keptArtifacts, sweptRows } = await this.store.pruneWorkHistory(maxKeep, async change => {
        // A leftover isolated worktree goes with its change; a branch carrying
        // commits stays (removeTaskWorktree only -d deletes, which git refuses
        // for unmerged work). A pruned change takes its links with it.
        const isolation = change.isolation
        if (isolation?.commitSha) {
          if (await removeCleanDeliveryWorktree(isolation.repoRoot, isolation.worktree, isolation.branch, isolation.commitSha, this.git())) {
            await this.dropDeliveryRef(isolation)
          }
        } else if (isolation?.kind === 'worktree') {
          await removeTaskWorktree({ repoRoot: isolation.repoRoot, worktree: isolation.worktree, branch: isolation.branch, baseSha: isolation.baseSha }, this.git()).catch(() => undefined)
        }
        await this.store.deleteLinksFor(change.id)
        // A tagged change records its terminal outcome on the recipe before its
        // rows are deleted; a removed recipe or an untagged change records none.
        const tag = change.recipe
        const recipe = tag ? this.taggedRecipe(change) : undefined
        if (!tag || !recipe) return
        await this.store.putRecipe(upsertRecipeOutcome(recipe, {
          changeId: change.id, title: change.title, revision: tag.revision,
          result: change.closeout ? 'accepted' : 'cancelled',
          failedRounds: this.store.work.failedRoundsAcrossInputs(change.id),
          ...runCostTotals(this.store.work.listRuns().filter(run => run.changeId === change.id)),
          at: change.updatedAt,
        }))
      }, this.now())
      // References are re-read right before the synchronous sweep: a snapshot
      // saved after the prune returned is either committed by now or still pending.
      if (prunedChanges.length > 0 || sweptRows > 0) pruneSnapshots(this.options.homeDir, new Set([...keptArtifacts, ...this.store.work.referencedArtifacts(), ...this.pendingArtifacts]))
    } catch { /* best-effort background retention cleanup */ }
  }

  /**
   * Capture the run's live scope and publish it as the baseline.
   * Relative paths resolve against the run's workspace root, not the process
   * working directory. A snapshot whose manifest already exists is left in place;
   * the next attempt uses a new id. A save that stopped before the manifest is
   * completed in that same directory.
   * `failOn` is the snapshot body's failure injection. Production callers omit it.
   */
  captureWorkBaseline(runId: string, attempt?: { readonly failOn?: string }) {
    return this.track(() => this.captureWorkBaselineNow(runId, attempt))
  }

  private async captureWorkBaselineNow(runId: string, attempt?: { readonly failOn?: string }) {
    const run = this.store.work.run(runId)
    if (!run) throw new DotError('dot/invalid', `unknown run ${runId}`)
    if (!scopeWrites(run.writeScope)) throw new DotError('dot/invalid', `${runId} does not write, so it has no baseline`)
    const root = existsSync(run.workspaceRoot) ? physicalPath(run.workspaceRoot) : run.workspaceRoot
    const scopes = run.writeScope.kind === 'workspace-exclusive'
      ? [{ path: root, type: 'directory' as const }]
      : run.writeScope.paths
    if (scopes.length === 0) throw new DotError('dot/invalid', `${runId} has no path to capture`)
    if (run.writeScope.kind !== 'workspace-exclusive') {
      for (const scope of scopes) {
        const rel = relativePath(root, this.scopeTarget(run.workspaceRoot, scope.path, root))
        const cover = defaultIgnoreCover(rel, process.platform, scope.type)
        if (cover) throw new DotError('dot/invalid', `explicit ${scope.type} target ${rel} is a default-ignored path/file (${cover}) and is not supported by delivery capture`)
      }
    }
    const explicit = run.writeScope.kind === 'paths'
      ? run.writeScope.paths.map(scope => ({ type: scope.type, rel: relativePath(root, this.scopeTarget(run.workspaceRoot, scope.path, root)) }))
      : []
    const ignored = [...await gitIgnoredPathsAsync(root)].sort()
    const gitProtected = [...new Set(explicit.filter(item => item.type === 'file' && item.rel !== '').map(item => item.rel))].sort()
    const gitOpenDirs = [...new Set(explicit.filter(item => item.type === 'directory' && item.rel !== '').map(item => item.rel))].sort()
    const filter = snapshotFilter({ ignored, protected: gitProtected, openDirs: gitOpenDirs })
    const files: SnapshotFile[] = []
    const exclusions: SnapshotExclusion[] = []
    const seen = new Set<string>()
    const seenExclusion = new Set<string>()
    for (const scope of scopes) {
      const absolute = this.scopeTarget(run.workspaceRoot, scope.path, root)
      let captured: Awaited<ReturnType<typeof captureScopeAsync>>
      try { captured = await captureScopeAsync(root, absolute, scope.type, process.platform, undefined, filter) } catch (error) {
        if (!(error instanceof SnapshotError) || error instanceof SnapshotGitIndexError) throw error
        throw new DotError('dot/invalid', error.message)
      }
      const conflict = captured.exclusions.find(item => isUnmergedLinkReason(item.reason))
      if (conflict) throw new DotError('dot/invalid', `${conflict.reason} at ${conflict.path}; resolve the Git conflict before capturing a baseline`)
      for (const file of captured.files) {
        const key = foldRel(file.path)
        if (seen.has(key)) continue
        seen.add(key)
        files.push(file)
      }
      for (const item of captured.exclusions) {
        const key = `${foldRel(item.path)}|${item.reason}`
        if (seenExclusion.has(key)) continue
        seenExclusion.add(key)
        exclusions.push(item)
      }
    }
    const id = this.nextBaselineArtifact(run.id, this.store.work.revision)
    this.pendingArtifacts.add(id)
    try {
      const nonGit = exclusions.some(item => isLinkReason(item.reason)) && snapshotIndexedLinkPaths(root) === undefined
      await saveSnapshot(join(this.options.homeDir, 'artifacts', id), files, attempt?.failOn, { root, ...(nonGit ? { nonGit: true } : {}), empty: files.length === 0, exclusions, gitIgnored: ignored, gitProtected, gitOpenDirs }, true)
      return await this.publishWorkBaseline(runId, this.store.work.revision, id)
    } catch (error) {
      if (error instanceof SnapshotSourceError) throw new DotError('dot/invalid', error.message)
      throw error
    } finally {
      this.pendingArtifacts.delete(id)
    }
  }

  /**
   * Save the current workspace as the delivery subject and name what changed against the published baselines.
   * The snapshot stays pending (kept from GC) until the caller releases it after recording the verification.
   */
  captureWorkSubject(changeId: string): Promise<DeliverySubject> {
    return this.track(() => this.captureWorkSubjectNow(changeId))
  }

  private async captureWorkSubjectNow(changeId: string): Promise<DeliverySubject> {
    const change = this.store.work.change(changeId)
    if (!change) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    const root = existsSync(change.cwd) ? physicalPath(change.cwd) : change.cwd
    const runs = this.store.work.listRuns().filter(run => run.changeId === change.id)
    const look = this.subjectLook()
    const writer = deliveryWriter(runs)
    for (const run of runs) {
      if (run.kind === 'review' || !scopeWrites(run.writeScope)) continue
      for (const ref of run.baselineRefs) {
        const gap = look.baselineLinkGap?.(ref, run)
        if (gap) throw new DotError('dot/invalid', gap)
      }
    }
    if (writer) this.checkWriteScopeLinks(writer.workspaceRoot, writer.writeScope)
    const writeScope = deliveryScope(runs)
    const scopes = writeScope.kind === 'workspace-exclusive' ? [{ path: root, type: 'directory' as const }] : writeScope.paths
    const scopeRoot = change.cwd
    const targets = this.deliveryTargets(scopeRoot, scopes, root)
    const scanScope = writeScope.kind === 'paths' ? { kind: 'paths' as const, paths: [...targets.keys()] } : writeScope
    const scoped = scopePathMatcher(scanScope, root, process.platform, scope => targets.get(scope)!)
    const baselineIgnored = new Set<string>()
    const baselineIgnoredFiles = new Set<string>()
    const baselineIgnoredDirs = new Set<string>()
    const baselineSaved: string[] = []
    for (const ref of change.baselineRefs) {
      try {
        const manifest = readManifest(join(this.options.homeDir, 'artifacts', ref.artifactRef))
        const rebase = (path: string) => rebaseSnapshotPath(path, ref.workspaceRoot, root)
        for (const item of manifest.gitIgnored ?? []) {
          const rel = rebase(item)
          if (rel !== undefined) baselineIgnored.add(rel)
        }
        for (const item of manifest.saved) {
          const rel = rebase(item.path)
          if (rel !== undefined) baselineSaved.push(rel)
        }
        for (const item of manifest.exclusions ?? []) {
          const rel = rebase(item.path)
          if (rel === undefined) continue
          if (isLinkReason(item.reason)) baselineSaved.push(rel)
          else if (item.reason === 'ignored file') baselineIgnoredFiles.add(foldRel(rel))
          else if (item.reason === 'ignored directory') baselineIgnoredDirs.add(foldRel(rel))
        }
      } catch { /* writerPrior below reports the missing or incomplete baseline */ }
    }
    const explicit = writeScope.kind === 'paths'
      ? [...targets].map(([scope, target]) => ({ type: scope.type, rel: relativePath(root, target) }))
      : []
    const currentIgnored = await gitIgnoredPathsAsync(root)
    for (const dir of baselineIgnoredDirs) baselineIgnoredFiles.delete(dir)
    const ignored = deliveryIgnoredPaths(root, currentIgnored, baselineIgnored, baselineIgnoredFiles)
    const gitProtected = [...new Set([...baselineSaved, ...explicit.filter(item => item.type === 'file').map(item => item.rel)].filter(path => path !== ''))].sort()
    const gitOpenDirs = [...new Set(explicit.filter(item => item.type === 'directory' && item.rel !== '').map(item => item.rel))].sort()
    const filter = snapshotFilter({ ignored, protected: gitProtected, openDirs: gitOpenDirs })
    const files = new Map<string, SnapshotFile>()
    const exclusions = new Map<string, SnapshotExclusion>()
    try {
      for (const [scope, target] of targets) {
        const rel = relativePath(root, target)
        const cover = defaultIgnoreCover(rel, process.platform, scope.type)
        if (cover) throw new Error(`explicit ${scope.type} target ${rel} is a default-ignored path/file (${cover}) and is not supported by delivery capture`)
        const collected = await captureScopeAsync(root, target, scope.type, process.platform, undefined, filter)
        const conflict = collected.exclusions.find(item => isUnmergedLinkReason(item.reason))
        if (conflict) throw new Error(`${conflict.reason} at ${conflict.path}`)
        for (const file of collected.files) files.set(foldRel(file.path), file)
        for (const item of collected.exclusions) exclusions.set(`${foldRel(item.path)}|${item.reason}`, item)
      }
    } catch (error) {
      if (!(error instanceof SnapshotError) || error instanceof SnapshotGitIndexError) throw error
      throw new DotError('dot/invalid', error.message)
    }
    const captured = { files: [...files.values()], exclusions: [...exclusions.values()], empty: files.size === 0 }
    let outOfScopePaths: string[] = []
    try {
      const outside = await scanScopeAsync(root, root, 'directory', process.platform, filter)
      outOfScopePaths = [...outside.files, ...outside.exclusions.map(item => item.path)].filter(rel => !scoped(rel))
    } catch { /* outside observations do not decide closeout */ }
    const stem = artifactName(`sub-${change.id}-${change.currentRevision}-${this.store.work.revision}`)
    if (!stem) throw new DotError('dot/invalid', `${change.id} has no subject id`)
    // A completed manifest is immutable, so a refused closeout's leftover snapshot
    // stays in place and the retry gets a fresh id.
    let id = stem
    let attempt = 2
    while (this.pendingArtifacts.has(id) || existsSync(join(this.options.homeDir, 'artifacts', id, 'manifest.json'))) {
      const next = artifactName(`${stem}-a${attempt}`)
      if (!next || next === id || attempt > 40) throw new DotError('dot/invalid', `${change.id} has too many failed subject attempts`)
      id = next
      attempt += 1
    }
    const prior = writerPrior(change.baselineRefs, runs, look.read, root)
    if (prior.missing) throw new DotError('dot/invalid', `baseline ${prior.missing} is missing or incomplete`)
    const scopedPrior = prior.files.filter(file => scoped(file.path))
    const restored = gitlinkOverBaselineFiles(scopedPrior, captured.files)
    if (restored) throw new DotError('dot/invalid', restored)
    const before = new Map(scopedPrior.map(file => [foldRel(file.path), file]))
    const deleted = [...before.values()]
      .filter(entry => !captured.files.some(file => foldRel(file.path) === foldRel(entry.path)))
      .filter(entry => !ignoreCovered(captured.exclusions, entry.path) && !captured.exclusions.some(item => isLinkReason(item.reason) && foldRel(item.path) === foldRel(entry.path)))
      .map(entry => ({ path: entry.path, deleted: true as const }))
    this.pendingArtifacts.add(id)
    let manifest: Awaited<ReturnType<typeof saveSnapshot>>
    try {
      manifest = await saveSnapshot(join(this.options.homeDir, 'artifacts', id), [...captured.files, ...deleted], undefined, {
        root, empty: captured.empty && deleted.length === 0, exclusions: captured.exclusions, gitIgnored: ignored, gitProtected, gitOpenDirs,
      })
    } catch (error) {
      this.pendingArtifacts.delete(id)
      if (error instanceof SnapshotSourceError) throw new DotError('dot/invalid', error.message)
      throw error
    }
    const changes: DeliverySubject['changes'][number][] = []
    const protectedDirty: string[] = []
    for (const entry of manifest.saved) {
      const prior = before.get(foldRel(entry.path))
      if (!prior) changes.push({ path: entry.path, kind: 'added', sha256: entry.sha256 })
      else if (prior.sha256 !== entry.sha256) changes.push({ path: entry.path, kind: 'modified', sha256: entry.sha256 })
      else protectedDirty.push(entry.path)
    }
    for (const entry of before.values()) {
      const still = manifest.saved.some(item => foldRel(item.path) === foldRel(entry.path))
      const noted = manifest.deleted.some(item => foldRel(item) === foldRel(entry.path))
      if (!still && !noted) {
        if (ignoreCovered(captured.exclusions, entry.path)) continue
        changes.push({ path: entry.path, kind: 'deleted' })
      }
    }
    for (const name of manifest.deleted) {
      if (!changes.some(item => item.kind === 'deleted' && foldRel(item.path) === foldRel(name))) changes.push({ path: name, kind: 'deleted' })
    }
    const subject: DeliverySubject = {
      workspaceRoot: scopeRoot, cwd: scopeRoot, baselineRefs: change.baselineRefs, artifactRef: id,
      changes, protectedDirty, exclusions: [...captured.exclusions], writeScope, outOfScopePaths,
    }
    return subject
  }

  /**
   * Read one source named by this verification.
   * The verification has to be the one requested and it has to match the current input.
   * An older input, an unbound id, or a path outside that delivery is refused before any file is opened.
   */
  readWorkSource(changeId: string, kind: 'evidence' | 'change', ref: string, bound: { readonly verificationId: string; readonly inputRef: string; readonly inputRevision: number }, options?: { readonly forceFull?: boolean; readonly view?: 'diff' }): { readonly ok: true; readonly source: string; readonly body: string; readonly truncated?: boolean; readonly totalBytes?: number } | { readonly ok: false; readonly code: 'missing' | 'stale' | 'invalid'; readonly message: string } {
    if (options?.view === 'diff' && kind !== 'change') return { ok: false, code: 'invalid', message: 'diff view applies to delivered files only' }
    const change = this.store.work.change(changeId)
    if (!change) return { ok: false, code: 'missing', message: `unknown change ${changeId}` }
    if (!bound.verificationId || !bound.inputRef || !Number.isInteger(bound.inputRevision) || bound.inputRevision < 1) {
      return { ok: false, code: 'stale', message: `${changeId} has no current verification` }
    }
    const verification = this.store.work.verification(bound.verificationId)
    if (!verification || verification.changeId !== changeId) return { ok: false, code: 'stale', message: `${bound.verificationId} is not bound to the current verification` }
    if (bound.inputRef !== verification.inputRef || bound.inputRevision !== verification.inputRevision || verification.inputRef !== change.currentInputRef || verification.inputRevision !== change.currentRevision) {
      return { ok: false, code: 'stale', message: `${bound.verificationId} is not bound to the current input` }
    }
    const asText = (source: string, bytes: Uint8Array) => {
      const maxBytes = options?.forceFull ? bytes.byteLength : 262_144
      const truncated = bytes.byteLength > maxBytes
      const slice = truncated ? bytes.subarray(0, maxBytes) : bytes
      const decoded = new TextDecoder('utf-8', { fatal: kind === 'change' && !truncated }).decode(slice)
      return {
        ok: true as const, source, totalBytes: bytes.byteLength, truncated,
        body: truncated ? `${decoded}\n… [truncated at 256 KiB; total ${bytes.byteLength} bytes]` : decoded,
      }
    }
    if (kind === 'evidence') {
      const parsed = parseEvidenceRef(ref)
      if (!parsed) return { ok: false, code: 'invalid', message: 'invalid evidence reference' }
      const checks = verification.checks.filter(check => check.evidenceRefs.includes(ref))
      if (!checks.length) return { ok: false, code: 'stale', message: `${ref} is not bound to ${verification.id}` }
      if (parsed.kind === 'run') {
        const report = this.readRunReport(parsed.runId)
        if (report === undefined) return { ok: false, code: 'missing', message: `run report ${parsed.runId} could not be read` }
        const bullet = parsed.scenario ? reportBullet(report, parsed.scenario) : undefined
        if (parsed.scenario && !bullet) return { ok: false, code: 'missing', message: `run report ${parsed.runId} has no Report bullet for ${parsed.scenario}` }
        return asText(`evidence:${ref}`, new TextEncoder().encode(bullet ? `${bullet}\n\n${report}` : report))
      }
      const subject = verification.subject
      const named = subject?.changes.find(item => foldRel(item.path) === foldRel(parsed.path))
      if (!subject || !named) return { ok: false, code: 'stale', message: `${ref} is not a delivered file of ${verification.id}` }
      if (named.kind === 'deleted' || !named.sha256) return { ok: false, code: 'missing', message: `${ref} was deleted in ${verification.id}` }
      if (!artifactName(subject.artifactRef) || artifactName(subject.artifactRef) !== subject.artifactRef) return { ok: false, code: 'invalid', message: 'delivery snapshot is not a single relative id' }
      try {
        const bodyBytes = readSnapshotEntry(join(this.options.homeDir, 'artifacts', subject.artifactRef), named.path)
        if (!bodyBytes || bodyBytes.byteLength === 0) return { ok: false, code: 'missing', message: `${ref} is missing from the delivery snapshot` }
        return asText(`change:${named.path}`, bodyBytes)
      } catch {
        return { ok: false, code: 'missing', message: `${ref} could not be read` }
      }
    }
    const subject = verification.subject
    const named = subject?.changes.find(item => item.path === ref)
    if (!subject || !named) return { ok: false, code: 'stale', message: `${ref} is not a delivered file of ${verification.id}` }
    if (options?.view === 'diff') return this.readWorkDiff(change, verification.id, subject, named)
    if (named.kind === 'deleted' || !named.sha256) return { ok: false, code: 'missing', message: `${ref} was deleted in ${verification.id}` }
    if (!artifactName(subject.artifactRef) || artifactName(subject.artifactRef) !== subject.artifactRef) return { ok: false, code: 'invalid', message: 'delivery snapshot is not a single relative id' }
    try {
      const bodyBytes = readSnapshotEntry(join(this.options.homeDir, 'artifacts', subject.artifactRef), named.path)
      if (!bodyBytes || bodyBytes.byteLength === 0) return { ok: false, code: 'missing', message: `${ref} is missing from the delivery snapshot` }
      return asText(`change:${named.path}`, bodyBytes)
    } catch {
      return { ok: false, code: 'missing', message: `${ref} could not be read` }
    }
  }

  /**
   * Unified diff of one delivered file against the same writer baseline the
   * added/modified/deleted classification compared against. `added` diffs
   * against empty, `deleted` against the baseline body, so deletions are
   * reviewable too. Binary or >256 KiB sides refuse with `invalid`; the
   * reader falls back to the full view.
   */
  private readWorkDiff(change: ChangeRecord, verificationId: string, subject: DeliverySubject, named: DeliverySubject['changes'][number]): { readonly ok: true; readonly source: string; readonly body: string } | { readonly ok: false; readonly code: 'missing' | 'invalid'; readonly message: string } {
    const artifacts = join(this.options.homeDir, 'artifacts')
    const invalid = { ok: false as const, code: 'invalid' as const, message: `${named.path} is binary or larger than 256 KiB; open the full file` }
    let right: Uint8Array = new Uint8Array()
    let rightNode: SnapshotNode | undefined
    if (named.kind !== 'deleted') {
      if (!artifactName(subject.artifactRef) || artifactName(subject.artifactRef) !== subject.artifactRef) return { ok: false, code: 'invalid', message: 'delivery snapshot is not a single relative id' }
      let delivered: ReturnType<typeof readSnapshotFile>
      try { delivered = readSnapshotFile(join(artifacts, subject.artifactRef), named.path) } catch { delivered = undefined }
      if (!delivered) return { ok: false, code: 'missing', message: `${named.path} is missing from the delivery snapshot` }
      right = delivered.body
      rightNode = delivered.node
    }
    let left: Uint8Array = new Uint8Array()
    let leftNode: SnapshotNode | undefined
    if (named.kind !== 'added') {
      const prior = this.diffPrior(change, verificationId, subject)
      if (prior.missing) return { ok: false, code: 'missing', message: `baseline ${prior.missing} is missing or incomplete` }
      const entry = prior.files.find(file => foldRel(file.path) === foldRel(named.path))
      if (entry) {
        let before: ReturnType<typeof readSnapshotFile>
        try { before = readSnapshotFile(join(artifacts, entry.artifactRef), entry.artifactPath) } catch { before = undefined }
        if (!before) return { ok: false, code: 'missing', message: `baseline ${entry.artifactRef} does not contain ${entry.artifactPath}` }
        left = before.body
        leftNode = before.node
      }
    }
    if (left.byteLength > 262_144 || right.byteLength > 262_144) return invalid
    let leftText: string, rightText: string
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    try {
      leftText = decoder.decode(left)
      rightText = decoder.decode(right)
    } catch { return invalid }
    // Heavy rewrites can take seconds of main-loop time even under the side cap;
    // jsdiff gives up past the timeout instead.
    const patch = createTwoFilesPatch(`a/${named.path}`, `b/${named.path}`, leftText, rightText, undefined, undefined, { context: 3, timeout: 1500 })
    if (patch === undefined) return { ok: false, code: 'invalid', message: `${named.path} has too many changes for a diff; open the full file` }
    const kind = (side: string, node?: SnapshotNode) => node ? `${side} mode ${node === 'symlink' ? '120000' : '160000'}` : `${side} type regular file`
    let body = patch
    if (named.kind === 'modified' && leftNode !== rightNode) {
      const oldKind = kind('old', leftNode)
      const newKind = kind('new', rightNode)
      if (leftText === rightText) {
        const terminated = leftText.endsWith('\n')
        const lines = leftText ? (terminated ? leftText.slice(0, -1) : leftText).split('\n') : []
        const range = lines.length === 1 ? '1' : lines.length ? `1,${lines.length}` : '0,0'
        const marker = !terminated && lines.length ? '\\ No newline at end of file\n' : ''
        const side = (prefix: string) => lines.map(line => `${prefix}${line}\n`).join('') + marker
        body += `@@ -${range} +${range} @@ ${oldKind} → ${newKind}\n${side('-')}${side('+')}`
      } else {
        body = `${oldKind}\n${newKind}\n${patch}`
      }
    }
    return { ok: true, source: `diff:${named.path}`, body }
  }

  /** writerPrior re-reads every baseline manifest per file; a subject's baseline set is immutable, so one lookup serves all its files. */
  private readonly diffPriors = new Map<string, ReturnType<typeof writerPrior>>()
  private diffPrior(change: ChangeRecord, verificationId: string, subject: DeliverySubject): ReturnType<typeof writerPrior> {
    // Change ids and artifact names restart after a factory reset; the key has
    // to tie the memo to this exact verification and baseline set as well.
    const key = `${verificationId}|${subject.artifactRef}|${subject.baselineRefs.map(ref => ref.artifactRef).join(',')}`
    const cached = this.diffPriors.get(key)
    if (cached) return cached
    const runs = this.store.work.listRuns().filter(run => run.changeId === change.id)
    const look = this.subjectLook()
    const prior = this.legacyDeliveryPrior(change, subject)
      ?? writerPrior(subject.baselineRefs, runs, look.read, subject.workspaceRoot)
    if (this.diffPriors.size >= 8) this.diffPriors.delete(this.diffPriors.keys().next().value!)
    this.diffPriors.set(key, prior)
    return prior
  }

  private legacyDeliveryPrior(change: ChangeRecord, subject: DeliverySubject): ReturnType<typeof writerPrior> | undefined {
    const root = subject.workspaceRoot
    if (!subject.baselineRefs.some(ref => !samePhysicalPath(ref.workspaceRoot, root))) return undefined
    const look = this.subjectLook()
    const manifest = look.read(subject.artifactRef)
    if (!manifest) return undefined
    const runs = this.store.work.listRuns().filter(run => run.changeId === change.id)
    const contains = scopePathMatcher(subject.writeScope, root)
    const scoped = (file: { path: string }) => contains(file.path)
    const rebased = writerPrior(subject.baselineRefs, runs, look.read, root)
    if (rebased.missing || !contributionGap(subject, rebased.files.filter(scoped), manifest)) return undefined
    const legacy = writerPrior(subject.baselineRefs, runs, look.read, undefined)
    if (!legacy.missing && !contributionGap(subject, legacy.files.filter(scoped), manifest)) return legacy
    return undefined
  }

  /** Check the review, close it to new deliveries, then stop. A late delivery cannot reuse this stop. */
  async holdWorkReview(runId: string) {
    const review = this.store.work.run(runId)
    this.abortQuietWait(review?.sessionId ?? review?.requestedSessionId, 'hold-review', true)
    const prepared = await this.store.work.prepareReviewHold(runId, this.now())
    if (!prepared.ok) return prepared
    this.abortQuietWait(prepared.sessionId, 'hold-review', true)
    const current = this.store.work.run(runId)
    if (current?.phase === 'settling' && current.closureEvidence?.jobsSettled) return current
    let report: { queueCleared: boolean; idle: boolean; jobsSettled: boolean | 'unknown' }
    try { report = await this.runHost().stop(prepared.sessionId) } catch {
      report = { queueCleared: false, idle: false, jobsSettled: 'unknown' }
    }
    if (!report.queueCleared || !report.idle || report.jobsSettled !== true) {
      return { ok: false as const, code: 'unknown' as const, message: `${runId} is not confirmed stopped` }
    }
    const held = await this.store.work.completeReviewHold(runId, prepared.updatedAt, { queueCleared: true, agentIdle: true, jobsSettled: true }, this.now())
    if ('id' in held) await this.captureRunReport(runId)
    return held
  }

  /**
   * The run's final assistant message is its report; closeout evidence refs
   * resolve against this captured copy, not the live session log.
   */
  private async captureRunReport(runId: string): Promise<boolean> {
    // A pre-reset run's report must not link a post-reset change reusing the id.
    const generation = this.resetGeneration
    if (this.resetting) return false
    const run = this.store.work.run(runId)
    if (!run?.sessionId || typeof this.host.latestReply !== 'function') return false
    const reply = await this.host.latestReply(run.sessionId, 20_000).catch(() => undefined)
    if (!reply?.trim() || this.resetting || this.resetGeneration !== generation) return false
    try {
      const dir = join(this.options.homeDir, 'artifacts', 'evidence')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, `${artifactName(runId)}.md`), reply)
      if (this.resetGeneration === generation) this.autoLinkReport(run.changeId, reply)
      return true
    } catch { return false }
  }

  private readRunReport(runId: string): string | undefined {
    try {
      const body = readFileSync(join(this.options.homeDir, 'artifacts', 'evidence', `${artifactName(runId)}.md`))
      return body.byteLength ? new TextDecoder().decode(body) : undefined
    } catch { return undefined }
  }

  /** Refuse an evidence ref with the resolvable forms and the runs it may name. */
  private evidenceRefHint(changeId: string, ref: string, reason?: string): DotError {
    const runIds = this.store.work.listRuns().filter(run => run.changeId === changeId).map(run => run.id)
    const detail = reason ? `${reason} ` : ''
    return new DotError('dot/invalid', `${detail}evidence ${ref} must resolve: run:<runId> for a run's final report, run:<runId>#<scenarioRef> for a Report bullet, or file:<path> for a delivered file. Runs of ${changeId}: ${runIds.join(', ') || 'none'}`)
  }

  private subjectLook(): SubjectLook {
    const root = join(this.options.homeDir, 'artifacts')
    const placeholdersByRoot = new Map<string, ReadonlySet<string> | undefined>()
    const scan = (workspaceRoot: string, scope: import('./work.ts').WriteScope | undefined, filter: import('./artifacts.ts').SnapshotFilter) => {
      const liveRoot = existsSync(workspaceRoot) ? physicalPath(workspaceRoot) : workspaceRoot
      if (!scope || scope.kind === 'workspace-exclusive') return scanScope(liveRoot, liveRoot, 'directory', process.platform, filter)
      const rows = [...this.deliveryTargets(workspaceRoot, scope.paths, liveRoot)]
        .map(([item, target]) => scanScope(liveRoot, target, item.type, process.platform, filter))
      return { files: [...new Set(rows.flatMap(row => row.files))], exclusions: [...new Map(rows.flatMap(row => row.exclusions).map(item => [`${foldRel(item.path)}|${item.reason}`, item])).values()] }
    }
    return {
      read: ref => {
        if (!artifactName(ref) || artifactName(ref) !== ref) return undefined
        try {
          return readManifest(join(root, ref))
        } catch { return undefined }
      },
      live: (workspaceRoot, scope, filter) => {
        try { return [...scan(workspaceRoot, scope, filter).files] } catch (error) {
          return error instanceof SnapshotGitIndexError ? error : undefined
        }
      },
      boundaries: (workspaceRoot, scope, filter) => {
        try { return [...scan(workspaceRoot, scope, filter).exclusions] } catch (error) {
          return error instanceof SnapshotGitIndexError ? error : undefined
        }
      },
      writeScopeLinkGap: (workspaceRoot, scope, approvedSymlinks) => {
        try { this.checkWriteScopeLinks(workspaceRoot, scope, approvedSymlinks) } catch (error) { return messageOf(error) }
      },
      baselineLinkGap: (ref, run) => {
        if (artifactName(ref.artifactRef) !== ref.artifactRef) return `baseline ${ref.artifactRef} is not a single relative id`
        let manifest
        try {
          manifest = readManifest(join(root, ref.artifactRef))
        } catch {
          return `baseline ${ref.artifactRef} is missing or incomplete`
        }
        if (manifest.recordsGitlinks && !manifest.nonGit) return
        const scoped = scopePathMatcher(run.writeScope, ref.workspaceRoot, process.platform, item => absoluteScopePath(ref.workspaceRoot, item.path))
        const hasLinkExclusion = manifest.exclusions?.some(item => isLinkReason(item.reason) && scoped(item.path))
        const baseline = manifest.recordsGitlinks ? 'non-Git' : 'pre-upgrade'
        const recovery = `this task cannot be closed on its ${baseline} baseline ${ref.artifactRef}; finish or discard it manually, then dispatch a new task`
        try {
          const indexedLinks = snapshotIndexedLinkPaths(ref.workspaceRoot)
          if (indexedLinks && (hasLinkExclusion || (!manifest.recordsGitlinks && indexedLinks.some(scoped)))) return recovery
        } catch (error) {
          if (!(error instanceof SnapshotGitIndexError)) throw error
          return hasLinkExclusion ? recovery : error.message
        }
      },
      body: (workspaceRoot, path, node, filter) => {
        try {
          if (node) return readSnapshotNode(workspaceRoot, path, node, filter)
          if (!placeholdersByRoot.has(workspaceRoot)) {
            placeholdersByRoot.set(workspaceRoot, snapshotSymlinkPlaceholderPaths(workspaceRoot))
          }
          if (placeholdersByRoot.get(workspaceRoot)?.has(foldRel(path))) return undefined
          return readSnapshotRegular(workspaceRoot, path)
        } catch { return undefined }
      },
    }
  }

  private async reviseOrCreate(args: Record<string, unknown>): Promise<string> {
    const text = (key: string) => typeof args[key] === 'string' ? args[key] as string : undefined
    const action = text('action')
    const title = text('title')
    const goal = text('goal')
    const dir = text('dir')
    const explicitRequirements = requirementList(args.requirements)
    if (args.requirements !== undefined && explicitRequirements === undefined) {
      throw new DotError('dot/invalid', 'requirements must be a JSON array')
    }
    const steps = args.steps === undefined ? undefined : stepList(args.steps)
    const constraints = constraintList(args.constraints)
    const userRequest = text('user_request')
    const deliverableLanguage = text('deliverable_language')
    const maxConcurrentRuns = typeof args.max_concurrent === 'number' ? args.max_concurrent : undefined
    const inputFields = {
      ...(constraints !== undefined ? { constraints } : {}),
      ...(userRequest !== undefined ? { userRequest } : {}),
      ...(deliverableLanguage !== undefined ? { deliverableLanguage } : {}),
    }
    if (action === 'create') {
      const created = await this.createChangeFromTool(args)
      const change = created.change
      const recipe = change.recipe ? this.store.recipe(change.recipe.id) : undefined
      const view = this.store.work.workView(change.id)
      return JSON.stringify({
        ...view,
        ...(created.forcedIsolation ? { isolationNote: "This directory is dot's own live checkout, so the task runs in a git worktree even though isolation was \"none\"." } : {}),
        ...(recipe ? { recipe: { id: recipe.id, name: recipe.name, revision: recipe.revision } } : {}),
      })
    }
    const changeId = text('task_id') ?? ''
    if (!changeId) throw new DotError('dot/invalid', 'task_id is required')
    const requirements = explicitRequirements
    const currentChange = this.store.work.change(changeId)
    const previousInput = currentChange ? this.store.work.input(currentChange.currentInputRef) : undefined
    const requirementsFromGoal = explicitRequirements !== undefined
      ? false
      : previousInput ? requirementsFollowGoal(previousInput) : undefined
    const changesInput = goal !== undefined || explicitRequirements !== undefined || steps !== undefined || dir !== undefined
      || constraints !== undefined || userRequest !== undefined || deliverableLanguage !== undefined
    const nextDir = dir !== undefined ? this.boundSelfDir(currentChange, dir) : undefined
    const revised = await this.store.work.reviseChange(changeId, {
      ...(title !== undefined ? { title } : {}),
      ...(goal !== undefined ? { goal } : {}),
      ...(nextDir !== undefined ? { cwd: nextDir } : {}),
      ...(requirements ? { requirements } : {}),
      ...(changesInput && requirementsFromGoal !== undefined ? { requirementsFromGoal } : {}),
      ...(steps ? { steps } : {}),
      ...inputFields,
      ...(maxConcurrentRuns !== undefined ? { maxConcurrentRuns } : {}),
      ...(typeof args.priority === 'number' ? { priority: args.priority as 1 | 2 | 3 } : {}),
      at: this.now(),
    })
    if (!('id' in revised)) throw new DotError('dot/invalid', revised.message)
    if (args.human_review === true) await this.store.work.requestOversight(revised.id, this.now())
    return JSON.stringify(this.store.work.workView(revised.id))
  }

  private git(): GitRunner { return this.options.git ?? runGit }

  /**
   * Mutual-exclusion identity for a run's cwd. A cwd inside
   * `<homeDir>/worktrees/` is a `dot/task-*` worktree only dot's own tasks
   * check out, so its worktree root is the exclusion root — not the repo's git
   * common dir, which would lock every linked worktree against the main
   * checkout and each other.
   */
  private rootHint(cwd: string): RootHint {
    const worktree = taskWorktreeRoot(cwd, this.options.homeDir)
    if (worktree !== undefined) return { workspaceRoot: worktree }
    return detectWorkspaceRoot(cwd)
  }

  /**
   * dot's own checkout is never a plain write target. A linked checkout gets
   * a git worktree whose merge rebuilds the bundle; the installed package is
   * the plugin manager's, so editing it is refused outright.
   */
  private selfIsolation(dir: string): 'worktree' | undefined {
    const self = this.options.selfInstall
    if (!self || !insideOrEqual(self.root, realpathOrResolve(dir))) return undefined
    if (self.mode === 'installed') {
      throw new DotError('dot/self', `${dir} is dot's own installed package, managed by the plugin manager; dot does not edit it. Changes to dot itself go to the maintainers as an issue or PR draft; settings, agreements, cognition and recipes change through their own tools.`)
    }
    return 'worktree'
  }

  /**
   * A change made before the self-checkout guard can still name dot's live
   * checkout. Its write runs stop at the one point every dispatch passes
   * between reservation and launch — a plain cwd has no merge step to rebuild
   * the bundle, and a failed build could leave dot unloadable. Isolated
   * changes merge through the worktree path and stay allowed, but only while
   * the actual cwd still lives in that worktree.
   */
  private selfRunBlocked(change: ChangeRecord, run: RunRecord | undefined, scope: WriteScope): boolean {
    const self = this.options.selfInstall
    if (!self || !scopeWrites(scope)) return false
    const root = self.root
    const isolation = change.isolation
    // Only a linked self-maintenance worktree gets cwd / workspace-exclusive
    // exemption; explicit scope.paths are always checked against live self.root.
    const selfWorktree = (() => {
      if (isolation?.kind !== 'worktree' || !this.sameRealPath(isolation.repoRoot, root)) return false
      try {
        return insideOrEqual(realpathOrResolve(isolation.worktree), realpathOrResolve(change.cwd))
      } catch {
        // A missing worktree still must not authorize a live-checkout cwd.
        return false
      }
    })()
    if (!selfWorktree && insideOrEqual(root, realpathOrResolve(change.cwd))) return true
    const scopeRoot = run?.workspaceRoot || change.cwd
    const scopeRootReal = realpathOrResolve(scopeRoot)
    if (self.mode === 'installed') {
      // Only the package itself is off-limits. A host project that merely
      // contains node_modules/ds-dot is a normal write target.
      if (scope.kind === 'workspace-exclusive') return !selfWorktree && insideOrEqual(root, scopeRootReal)
      return scope.paths.some(entry => {
        try {
          return insideOrEqual(root, realpathOrResolve(absoluteScopePath(scopeRoot, entry.path)))
        } catch {
          return false
        }
      })
    }
    if (scope.kind === 'workspace-exclusive') {
      if (selfWorktree) return false
      return insideOrEqual(scopeRootReal, root) || insideOrEqual(root, scopeRootReal)
    }
    return scope.paths.some(entry => {
      try {
        const absolute = realpathOrResolve(absoluteScopePath(scopeRoot, entry.path))
        return insideOrEqual(root, absolute) || (entry.type === 'directory' && insideOrEqual(absolute, root))
      } catch {
        return false
      }
    })
  }

  /**
   * Revise must not walk an isolated self task back onto the live checkout,
   * and must not aim a normal task at an installed package. Linked live
   * checkout paths remap into the existing worktree.
   */
  private boundSelfDir(change: ChangeRecord | undefined, dir: string): string {
    if (!change) {
      this.selfIsolation(dir)
      return dir
    }
    const isolation = change.isolation
    if (isolation?.kind === 'worktree') {
      const requested = realpathOrResolve(dir)
      const worktree = realpathOrResolve(isolation.worktree)
      if (insideOrEqual(worktree, requested)) return dir
      const repoRoot = realpathOrResolve(isolation.repoRoot)
      if (insideOrEqual(repoRoot, requested)) {
        const rel = relative(repoRoot, requested)
        return rel && rel !== '.' ? join(isolation.worktree, rel) : isolation.worktree
      }
      throw new DotError('dot/self', `${dir} leaves the isolated worktree for this task; stay inside ${isolation.worktree} or the original checkout at ${isolation.repoRoot}.`)
    }
    this.selfIsolation(dir)
    return dir
  }

  /** Persist the original checkout, not the ephemeral worktree path, when saving a recipe from an isolated task. */
  private recipeDirFromChange(change: ChangeRecord): { dir: string; isolation?: 'worktree' } {
    const isolation = change.isolation
    if (isolation?.kind !== 'worktree') return { dir: change.cwd }
    const rel = relativePhysicalPath(isolation.worktree, change.cwd)
    const dir = rel ? join(isolation.repoRoot, rel) : isolation.repoRoot
    return { dir, isolation: 'worktree' }
  }

  /** Map in-checkout absolute write paths onto the worktree; keep paths already in the worktree and relative paths; reject anything outside both. */
  private remapSelfScopePaths(fromRoot: string, toRoot: string, paths: string, preserveSpelling = false): string {
    const listed = pathScope(paths)
    if (!listed) return paths
    const from = realpathOrResolve(fromRoot)
    const to = realpathOrResolve(toRoot)
    return JSON.stringify(listed.map(entry => {
      if (!isAbsolute(entry.path)) return entry
      const lexicalRoot = preserveSpelling && insideOrEqual(fromRoot, entry.path) ? fromRoot : from
      const absolute = preserveSpelling && insideOrEqual(lexicalRoot, entry.path) ? entry.path : realpathOrResolve(entry.path)
      if (insideOrEqual(to, absolute)) return entry
      if (!insideOrEqual(lexicalRoot, absolute)) {
        throw new DotError('dot/invalid', `scope ${entry.path} is outside ${fromRoot}`)
      }
      const rel = relative(lexicalRoot, absolute)
      return { path: rel && rel !== '.' ? join(toRoot, rel) : toRoot, type: entry.type }
    }))
  }

  private worktreeScopePaths(cwd: string, paths: string): string {
    const listed = pathScope(paths)
    return listed ? JSON.stringify(listed.map(entry => isAbsolute(entry.path)
      ? entry
      : { ...entry, path: this.scopeTarget(cwd, entry.path) })) : paths
  }

  /** Open a dot/task-* worktree for `dir`; a git failure reads as dot/invalid like create reports it. */
  private async taskWorktreeFor(dir: string, base?: { readonly ref: string; readonly remote?: string }): Promise<TaskWorktree> {
    try {
      return await createTaskWorktree({ dir, homeDir: this.options.homeDir, ...(base !== undefined ? { base } : {}) }, this.git())
    } catch (error) {
      throw new DotError('dot/invalid', `isolation "worktree" could not be prepared: ${messageOf(error)}`)
    }
  }

  /** The create branch of dot_task: returns the created record so callers (recipe dispatch) need not parse the view JSON. */
  private async createChangeFromTool(args: Record<string, unknown>): Promise<{ readonly change: ChangeRecord; readonly forcedIsolation: boolean }> {
    this.assertOpen()
    const text = (key: string) => typeof args[key] === 'string' ? args[key] as string : undefined
    const title = text('title')
    const goal = text('goal')
    const dir = text('dir')
    const explicitRequirements = requirementList(args.requirements)
    if (args.requirements !== undefined && explicitRequirements === undefined) {
      throw new DotError('dot/invalid', 'requirements must be a JSON array')
    }
    const steps = args.steps === undefined ? undefined : stepList(args.steps)
    const constraints = constraintList(args.constraints)
    const userRequest = text('user_request')
    const deliverableLanguage = text('deliverable_language')
    const maxConcurrentRuns = typeof args.max_concurrent === 'number' ? args.max_concurrent : undefined
    const recipe = text('recipe') === undefined ? undefined : this.requireRecipe(text('recipe')!)
    const createTitle = title ?? recipe?.name
    const createGoal = goal ?? recipe?.goal
    const createDir = dir ?? recipe?.dir
    const createConstraints = constraints ?? recipe?.constraints
    const createLanguage = deliverableLanguage ?? recipe?.deliverableLanguage
    if (!createTitle?.trim() || !createGoal?.trim() || !createDir || !isAbsolute(createDir)) throw new DotError('dot/invalid', 'title, goal and an absolute dir are required')
    const requirements = explicitRequirements
      ?? (recipe ? recipeRequirements(recipe, createGoal) : undefined)
      ?? goalRequirements(createGoal)
    const isolationArg = args.isolation
    if (isolationArg !== undefined && isolationArg !== 'none' && isolationArg !== 'worktree') {
      throw new DotError('dot/invalid', 'isolation must be "none" or "worktree"')
    }
    const forcedIsolation = this.selfIsolation(createDir) === 'worktree'
    const wantsWorktree = forcedIsolation || isolationArg === 'worktree' || (isolationArg === undefined && recipe?.isolation === 'worktree')
    const baseRef = typeof args.base_ref === 'string' && args.base_ref.trim() !== '' ? args.base_ref.trim() : undefined
    const baseRemote = typeof args.base_remote === 'string' && args.base_remote.trim() !== '' ? args.base_remote.trim() : undefined
    if (baseRemote !== undefined && baseRef === undefined) throw new DotError('dot/invalid', 'base_remote needs base_ref')
    if ((baseRef !== undefined || baseRemote !== undefined) && !wantsWorktree) throw new DotError('dot/invalid', 'base_ref and base_remote need isolation "worktree"')
    const base = baseRef === undefined ? undefined : { ref: baseRef, ...(baseRemote !== undefined ? { remote: baseRemote } : {}) }
    const storedBase = base === undefined ? undefined : { ref: base.ref, ...(base.remote !== undefined ? { remote: sanitizeRemoteDisplay(base.remote) } : {}) }
    let worktree: TaskWorktree | undefined
    if (wantsWorktree) {
      worktree = await this.taskWorktreeFor(createDir, base)
      if (this.closing) {
        await removeTaskWorktree({ repoRoot: worktree.repoRoot, worktree: worktree.worktree, branch: worktree.branch, baseSha: worktree.baseSha }, this.git()).catch(() => undefined)
        throw new DotError('dot/disposed', 'dot is shutting down')
      }
    }
    let change: ChangeRecord
    try {
      change = await this.store.work.createChange({
        title: createTitle, cwd: worktree?.cwd ?? createDir, goal: createGoal,
        requirements,
        requirementsFromGoal: explicitRequirements === undefined && (recipe === undefined || requirementsFollowGoal(recipe)),
        ...(steps ? { steps } : {}),
        ...(createConstraints !== undefined ? { constraints: createConstraints } : {}),
        ...(userRequest !== undefined ? { userRequest } : {}),
        ...(createLanguage !== undefined ? { deliverableLanguage: createLanguage } : {}),
        ...(recipe ? { recipe: { id: recipe.id, revision: recipe.revision } } : {}),
        ...(worktree !== undefined ? {
          isolation: {
            kind: 'worktree' as const, repoRoot: worktree.repoRoot, worktree: worktree.worktree,
            branch: worktree.branch, baseSha: worktree.baseSha,
            ...(storedBase !== undefined ? { base: storedBase } : {}),
            state: 'active' as const, at: this.now(),
          },
        } : {}),
        ...(maxConcurrentRuns !== undefined ? { maxConcurrentRuns } : {}),
        ...(typeof args.priority === 'number' ? { priority: args.priority as 1 | 2 | 3 } : {}),
        at: this.now(),
      })
    } catch (error) {
      if (worktree !== undefined) {
        await removeTaskWorktree({ repoRoot: worktree.repoRoot, worktree: worktree.worktree, branch: worktree.branch, baseSha: worktree.baseSha }, this.git()).catch(() => undefined)
      }
      if (error instanceof InputShapeError) throw new DotError('dot/invalid', error.message)
      throw error
    }
    const humanReview = args.human_review !== undefined ? args.human_review === true : recipe?.humanReview === true
    if (humanReview) await this.store.work.requestOversight(change.id, this.now())
    void this.pruneWorkArtifactsIfNeeded()
    return { change, forcedIsolation }
  }

  private async reserveFromTool(args: Record<string, unknown>, origin?: RunOrigin, expected?: ChangeRecord): Promise<{ changeId: string; runId: string; phase: RunRecord['phase']; requestedSessionId: string }> {
    const changeId = typeof args.task_id === 'string' ? args.task_id : ''
    const role = typeof args.role === 'string' ? args.role : 'work'
    if (role !== 'work' && role !== 'rework' && role !== 'review') throw new DotError('dot/invalid', 'invalid role')
    const change = this.store.work.change(changeId)
    if (!change) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    const write = args.access === 'write'
    const paths = pathScope(args.paths)
    if (role !== 'review' && paths && paths.length > 0 && args.access !== 'write') {
      throw new DotError('dot/invalid', `these paths are a write scope, so access must be "write". Example: access "write", paths ${WRITE_PATHS_EXAMPLE}. access "read" cannot write them, and the run is not reserved.`)
    }
    const listed = jsonArray(args.step_refs)
    const stepRefs = listed?.map(item => String(item))
    const reserved = await this.store.work.reserveRun({
      changeId, kind: role, cwd: change.cwd, root: this.rootHint(change.cwd),
      ...(expected ? { expected: { cwd: expected.cwd, inputRef: expected.currentInputRef } } : {}),
      ...(stepRefs ? { stepRefs } : {}),
      ...(origin ? { origin } : {}),
      writeScope: role === 'review'
        ? { kind: 'workspace-exclusive' }
        : { kind: 'paths', paths: paths ?? (write ? [{ path: change.cwd, type: 'directory' as const }] : []) },
      at: this.now(),
    })
    if (!reserved.ok) throw new DotError('dot/invalid', reserved.message)
    return { changeId, runId: reserved.run.id, phase: reserved.run.phase, requestedSessionId: reserved.run.requestedSessionId }
  }

  private readWork(changeId: string, inputRef?: string): string {
    const change = this.store.work.change(changeId)
    if (!change) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    if (inputRef) {
      const row = this.store.work.input(inputRef)
      if (!row || row.changeId !== changeId) throw new DotError('dot/invalid', `unknown input ${inputRef}`)
      return JSON.stringify({ ...row, constraints: row.constraints ?? [] })
    }
    const view = this.workBoard(changeId)
    const material = this.store.work.input(change.currentInputRef)
    return JSON.stringify({
      ...view,
      goal: material?.goal,
      requirements: material?.requirements ?? [],
      steps: change.steps.map(step => {
        const spec = material?.steps.find(item => item.stepRef === step.stepRef)
        return {
          stepRef: step.stepRef,
          text: spec?.text ?? '',
          done: step.done,
          inputRef: step.inputRef,
          ...(spec?.covers ? { covers: spec.covers } : {}),
          ...(spec?.after ? { after: spec.after } : {}),
          ...(step.runId ? { runId: step.runId } : {}),
        }
      }),
      constraints: material?.constraints ?? [],
      userRequest: material?.userRequest ?? null,
      deliverableLanguage: material?.deliverableLanguage ?? null,
      ...(change.recipe ? { recipe: { id: change.recipe.id, name: this.taggedRecipe(change)?.name ?? null, revision: change.recipe.revision } } : {}),
      // lastEvent carries GitHub-authored title/summary (comment bodies etc.):
      // fence them as untrusted in tool output; the board keeps plain text.
      links: this.store.linksFor(changeId).map(link => link.lastEvent === undefined ? link : {
        ...link,
        lastEvent: { ...link.lastEvent, title: fenceUntrusted(link.lastEvent.title), summary: fenceUntrusted(link.lastEvent.summary) },
      }),
      maxConcurrentRuns: change.maxConcurrentRuns,
      failedRounds: this.store.work.failedRounds(changeId),
      history: this.store.work.inputsFor(changeId).map(row => ({ id: row.id, revision: row.revision, goal: row.goal })),
    })
  }

  /** link/unlink attach or drop the GitHub target an inbox event can bind to. */
  private async linkFromTool(args: Record<string, unknown>, unlink: boolean): Promise<string> {
    const changeId = typeof args.task_id === 'string' ? args.task_id : ''
    const ref = typeof args.ref === 'string' ? args.ref : ''
    if (!changeId) throw new DotError('dot/invalid', 'task_id is required')
    if (!this.store.work.change(changeId)) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    const target = parseLinkRef(ref)
    if (!target) throw new DotError('dot/invalid', `ref ${ref} must be a GitHub pull/issue URL, owner/repo#N, or owner/repo@branch`)
    const label = `${target.repo}${target.number !== undefined ? `#${target.number}` : `@${target.branch}`}`
    const id = taskLinkId(changeId, target)
    if (unlink) {
      await this.store.deleteLink(id)
      return `unlinked ${label} from ${changeId}`
    }
    if (this.store.link(id)) return `already linked ${label} to ${changeId}`
    await this.store.putLink(this.learnFromStoredInbox(makeTaskLink(changeId, target, 'dot', this.now())))
    return `linked ${label} to ${changeId}`
  }

  private async controlFromTool(args: Record<string, unknown>): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : ''
    const changeId = typeof args.task_id === 'string' ? args.task_id : ''
    if (!changeId) throw new DotError('dot/invalid', 'task_id is required')
    if (action === 'cancel') {
      if (args.run_id !== undefined) {
        const runId = typeof args.run_id === 'string' ? args.run_id : ''
        const lastReported = this.fakeRunningReports.get(runId)
        const found = lastReported === undefined ? undefined : (await this.lifecycle.fakeRunningCandidates(this.now()))
          .find(candidate => candidate.runId === runId && candidate.changeId === changeId && candidate.lastActivityAt === lastReported)
        const run = this.store.work.run(runId)
        if (!found || run?.phase !== 'active' || run.creation !== 'confirmed' ||
          run.sessionId !== found.sessionId || run.requestedSessionId !== found.sessionId ||
          this.store.work.sessionRun(found.sessionId)?.id !== runId) {
          throw new DotError('dot/invalid', `${runId || 'run_id'} is not a confirmed run of ${changeId} that is still fake-running after a routine check.`)
        }
        const finished = await finishWork(this.store.work, this.runHost(), run.id, 'stopped', this.now(), 'fake-running')
        this.store.workChanged()
        if (!finished.ok) throw new DotError('dot/unknown', `${finished.message}. Do not re-dispatch until the stop is confirmed.`)
        const merge = this.taskMerges.get(run.id)
        this.taskMerges.delete(run.id)
        await this.captureRunReport(run.id).catch(() => undefined)
        if (merge) {
          return `stopped ${run.id} on ${changeId}; if the merge is still needed on this revision, use action=merge to verify the PR again before retrying. Tell the human what you did.`
        }
        const retry = {
          action: 'dispatch', task_id: changeId, expected_input_revision: run.inputRevision,
          role: run.kind, access: scopeWrites(run.writeScope) && run.kind !== 'review' ? 'write' : 'read',
          ...(run.writeScope.kind === 'paths' && run.writeScope.paths.length ? { paths: JSON.stringify(run.writeScope.paths) } : {}),
          step_refs: JSON.stringify(run.stepRefs),
          ...(run.expectedPreset ? { preset: run.expectedPreset } : {}),
          message: 'Continue the stored work order after the previous run stalled. Check the current state before repeating any action.',
        }
        return `stopped ${run.id} on ${changeId}; to retry, use these dispatch arguments and preserve any explicitly chosen model. Tell the human what you did.\n${JSON.stringify(retry)}`
      }
      const cancelled = await this.cancelWorkChange(changeId)
      if (!cancelled.ok) throw new DotError('dot/invalid', cancelled.message)
      return `cancelled ${changeId}`
    }
    const current = this.store.work.change(changeId)
    if (!current) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    if (current.control === 'cancelled') throw new DotError('dot/invalid', `${changeId} is cancelled`)
    const control = action === 'pause' ? 'paused' as const : 'open' as const
    const changed = await this.store.work.setControl(changeId, control, this.now())
    if (!('id' in changed)) throw new DotError('dot/invalid', changed.message)
    return `${control} ${changeId}`
  }

  private async stepFromTool(args: Record<string, unknown>): Promise<string> {
    const changeId = typeof args.task_id === 'string' ? args.task_id : ''
    const stepRef = typeof args.step_ref === 'string' ? args.step_ref : ''
    const runId = typeof args.run_id === 'string' ? args.run_id : ''
    const expectedInputRevision = typeof args.expected_input_revision === 'number' ? args.expected_input_revision : this.soleInputRevision(changeId)
    if (!changeId || !stepRef || expectedInputRevision === undefined) {
      throw new DotError('dot/invalid', 'step requires task_id, step_ref and expected_input_revision')
    }
    const noted = await this.store.work.noteStep(changeId, stepRef, runId || undefined, expectedInputRevision, this.now())
    if (!('id' in noted)) throw new DotError('dot/invalid', noted.message)
    return `step ${stepRef} done on ${changeId}${runId ? ` by ${runId}` : ''}`
  }

  private async finishFromTool(args: Record<string, unknown>): Promise<string> {
    const runId = typeof args.run_id === 'string' ? args.run_id : ''
    if (!runId) throw new DotError('dot/invalid', 'run_id is required')
    const phase = args.verdict === 'fail' ? 'failed' as const : 'completed' as const
    const finished = await this.finishWorkRun(runId, phase)
    if (!finished.ok) throw new DotError('dot/invalid', finished.message)
    return `${phase} ${runId}`
  }

  private async decideFromTool(args: Record<string, unknown>): Promise<string> {
    const changeId = typeof args.task_id === 'string' ? args.task_id : ''
    const change = this.store.work.change(changeId)
    if (!change) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    const expectedInputRevision = typeof args.expected_input_revision === 'number' ? args.expected_input_revision : change.currentRevision
    const verificationId = typeof args.verification_id === 'string' ? args.verification_id : ''
    const subjectKey = typeof args.expected_subject_key === 'string' ? args.expected_subject_key : ''
    if (!verificationId || !subjectKey) throw new DotError('dot/invalid', 'decide requires verification_id and expected_subject_key')
    if (!change.oversight?.requested || change.oversight.inputRef !== change.currentInputRef) {
      const asked = await this.store.work.requestOversight(changeId, this.now())
      if (!('id' in asked)) throw new DotError('dot/invalid', asked.message)
    }
    // Human-required: only the human entry point may record this decision, so dot cannot answer its own request.
    const opened = this.pending.open({
      kind: 'approval',
      humanRequired: true,
      sessionId: this.store.dotSessionId || changeId,
      subject: `Look at ${changeId}`,
      detail: JSON.stringify({ changeId, inputRevision: expectedInputRevision, verificationId, subjectKey }),
    })
    return `pending ${opened.id} for ${changeId}`
  }

  /**
   * One-call closeout. The caller must name the input it read and pass an explicit
   * check per required item. Evidence text does not invent those verdicts.
   * A review already released as rework still blocks this same input.
   */
  private async closeoutFromTool(args: Record<string, unknown>): Promise<string> {
    const changeId = typeof args.task_id === 'string' ? args.task_id : ''
    const change = this.store.work.change(changeId)
    if (!change) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    const soleInput = this.soleInput(changeId)
    const expectedRef = typeof args.expected_input_ref === 'string' && args.expected_input_ref ? args.expected_input_ref : soleInput?.inputRef ?? ''
    const expectedRevision = typeof args.expected_input_revision === 'number' && Number.isInteger(args.expected_input_revision)
      ? args.expected_input_revision
      : soleInput?.inputRevision
    if (!expectedRef || expectedRevision === undefined) {
      throw new DotError('dot/invalid', `closeout requires expected_input_ref and expected_input_revision for ${change.currentInputRef}@${change.currentRevision}. Copy inputRef and revision from action=read. Do not omit them.`)
    }
    if (expectedRef !== change.currentInputRef || expectedRevision !== change.currentRevision) {
      throw new DotError('dot/invalid', `expected input ${expectedRef}@${expectedRevision} is not current ${change.currentInputRef}@${change.currentRevision}`)
    }
    // The human's approval is for this same named input. Omitting the fields never selects current.
    // acceptWork still re-verifies live workspace SHA-256 bytes against its snapshot before closing out.
    const approvedDecision = change.oversight?.inputRef === expectedRef
      && change.oversight.inputRevision === expectedRevision
      && change.oversight.decision?.result === 'accept'
      && change.oversight.decision.source === 'user'
      ? change.oversight.decision
      : undefined
    if (approvedDecision) {
      const decidedVerificationId = approvedDecision.verificationId
      const decidedSubjectKey = approvedDecision.subjectKey
      if (!decidedVerificationId || !decidedSubjectKey) {
        throw new DotError('dot/invalid', `the human's approval of ${changeId} named no verification to close out`)
      }
      const decided = this.store.work.verification(decidedVerificationId)
      const legacyApproval = change.control === 'open' && !change.closeout
        && decided?.changeId === changeId && decided.inputRef === expectedRef && decided.inputRevision === expectedRevision
        && decided.verdict === 'accept' && decided.subjectKey === decidedSubjectKey
        && decided.subject && this.legacyDeliveryPrior(change, decided.subject)
      if (!legacyApproval) {
        const accepted = await this.acceptWork(
          changeId,
          decidedVerificationId,
          expectedRef,
          decidedSubjectKey,
          'tool',
          { expectedInputRevision: expectedRevision, expectedVerificationId: decidedVerificationId },
        )
        if (!('id' in accepted)) throw new DotError('dot/invalid', accepted.message)
        return `accepted ${changeId} at ${accepted.closeout?.subjectKey ?? decidedSubjectKey}`
      }
      if (!jsonArray(args.checks)?.length) {
        throw new DotError('dot/invalid', 'The approved delivery uses old worktree paths. Retry closeout with fresh checks to prepare a corrected delivery for human review.')
      }
    }
    const rawChecks = jsonArray(args.checks)
    if (!rawChecks || rawChecks.length === 0) {
      throw new DotError('dot/invalid', 'closeout requires checks, a JSON array of {requirementRef, applicability, verdict, evidenceRefs}. Include every required item. When the input has no requirements, include an explicit goal check. Review notes belong on each check; a summary does not pass checks.')
    }
    const checks: { requirementRef: string; applicability: 'applicable' | 'not-applicable'; verdict: 'pass' | 'fail' | 'not-applicable'; evidenceRefs: string[]; note?: string }[] = []
    for (const item of rawChecks) {
      if (!item || typeof item !== 'object') throw new DotError('dot/invalid', 'each check must be an object')
      const row = item as { requirementRef?: unknown; applicability?: unknown; verdict?: unknown; evidenceRefs?: unknown; note?: unknown }
      if (typeof row.requirementRef !== 'string' || !row.requirementRef) throw new DotError('dot/invalid', 'each check needs requirementRef')
      if (row.applicability !== 'applicable' && row.applicability !== 'not-applicable') {
        throw new DotError('dot/invalid', `applicability must be applicable or not-applicable, not ${String(row.applicability)}`)
      }
      if (row.verdict !== 'pass' && row.verdict !== 'fail' && row.verdict !== 'not-applicable') {
        throw new DotError('dot/invalid', 'each check needs verdict pass, fail, or not-applicable')
      }
      if (!Array.isArray(row.evidenceRefs) || row.evidenceRefs.some(ref => typeof ref !== 'string')) {
        throw new DotError('dot/invalid', 'each check needs evidenceRefs')
      }
      if (row.verdict === 'pass' && row.evidenceRefs.length === 0) {
        throw new DotError('dot/invalid', `check ${row.requirementRef} passes with no evidence; cite run:<runId>, run:<runId>#<scenarioRef>, or file:<path>`)
      }
      checks.push({
        requirementRef: row.requirementRef,
        applicability: row.applicability,
        verdict: row.verdict,
        evidenceRefs: row.evidenceRefs,
        ...(typeof row.note === 'string' ? { note: row.note } : {}),
      })
    }
    const material = this.store.work.input(expectedRef)
    if (!material || material.changeId !== changeId) throw new DotError('dot/invalid', `unknown input ${expectedRef}`)
    const requiredReqs = material.requirements.filter(item => item.required)
    if (requiredReqs.length === 0) {
      const goal = checks.find(item => item.requirementRef === 'goal')
      if (!goal || goal.applicability !== 'applicable' || goal.verdict !== 'pass' || goal.evidenceRefs.length === 0) {
        throw new DotError('dot/invalid', 'closeout with no requirements needs an explicit goal check: applicable, verdict pass, and evidenceRefs. A summary does not pass it.')
      }
    } else {
      const covered = new Set(checks.map(item => item.requirementRef))
      const missing = requiredReqs.filter(item => !covered.has(item.requirementRef)).map(item => item.requirementRef)
      if (missing.length) throw new DotError('dot/invalid', `checks are incomplete: required ${missing.join(', ')} has no check. Add those checks. Do not remove requirements to make closeout pass.`)
    }
    const allRuns = this.store.work.listRuns().filter(run => run.changeId === changeId)
    // Same rule as accept: a rework rejection blocks only a delivery that has nothing newer.
    // A writer/rework that settled after it, a later review, or a verification already recorded after it may close out.
    // The checks on this call are not that later verification.
    const latestReject = allRuns.reduce<RunRecord | undefined>((latest, run) => {
      if (run.kind !== 'review' || run.phase !== 'stopped' || run.closeReason !== 'rework') return latest
      if (run.inputRef !== expectedRef || run.inputRevision !== expectedRevision) return latest
      if (!latest || run.updatedAt > latest.updatedAt || (run.updatedAt === latest.updatedAt && run.id > latest.id)) return run
      return latest
    }, undefined)
    if (latestReject) {
      const produced = allRuns.some(run => run.kind !== 'review' && run.createdAt > latestReject.updatedAt && (run.phase === 'completed' || run.phase === 'failed') && !!run.closureEvidence?.jobsSettled)
      const laterReview = allRuns.some(run => run.kind === 'review' && run.id !== latestReject.id && run.createdAt > latestReject.updatedAt)
      const recorded = this.store.work.latestVerification(changeId)
      const laterVerification = !!recorded && recorded.inputRef === expectedRef && recorded.inputRevision === expectedRevision && recorded.createdAt > latestReject.updatedAt
      if (!produced && !laterReview && !laterVerification) {
        throw new DotError('dot/invalid', `${latestReject.id} rejected this delivery; record a new verification after the rework`)
      }
    }
    const namedReviewId = typeof args.review_run_id === 'string' ? args.review_run_id.trim() : ''
    // Validate a named review before any host side effect: holding stops a session,
    // so a review run of another change must be refused here, not after it was held.
    const namedReview = namedReviewId ? this.store.work.run(namedReviewId) : undefined
    if (namedReviewId && (!namedReview || namedReview.changeId !== changeId || namedReview.kind !== 'review')) {
      throw new DotError('dot/invalid', `review run ${namedReviewId} is not a review of ${changeId}`)
    }
    if (namedReview && ['completed', 'failed', 'stopped'].includes(namedReview.phase)) {
      throw new DotError('dot/invalid', `review run ${namedReview.id} is already ${namedReview.phase}`)
    }
    const openReview = namedReview ?? allRuns.find(run => run.kind === 'review' && !['completed', 'failed', 'stopped'].includes(run.phase))
    // Grammar and ownership are checked before the hold stops a live session.
    for (const check of checks) for (const ref of check.evidenceRefs) {
      const parsed = parseEvidenceRef(ref)
      if (!parsed) throw this.evidenceRefHint(changeId, ref)
      if (parsed.kind === 'run') {
        const run = this.store.work.run(parsed.runId)
        if (!run || run.changeId !== changeId) throw this.evidenceRefHint(changeId, ref, `${parsed.runId} is not a run of ${changeId}.`)
      }
    }
    if (openReview) {
      const held = await this.holdWorkReview(openReview.id)
      if (!('id' in held)) throw new DotError('dot/invalid', held.message)
    }
    const subject = await this.captureWorkSubject(changeId)
    let recorded: Awaited<ReturnType<DotService['recordWorkVerification']>>
    try {
      // Resolvability: the captured report must exist (one capture retry here if
      // finish missed it), the scenario must be a filled Report bullet, and the
      // file a change this delivery captured — deletions included.
      for (const check of checks) for (const ref of check.evidenceRefs) {
        const parsed = parseEvidenceRef(ref)!
        if (parsed.kind === 'run') {
          let report = this.readRunReport(parsed.runId)
          if (report === undefined && (await this.captureRunReport(parsed.runId))) report = this.readRunReport(parsed.runId)
          if (report === undefined) throw this.evidenceRefHint(changeId, ref, `no captured report for ${parsed.runId}.`)
          if (parsed.scenario && !reportBullet(report, parsed.scenario)) throw this.evidenceRefHint(changeId, ref, `run report ${parsed.runId} has no filled "### Report" bullet for ${parsed.scenario}.`)
        } else if (!subject.changes.some(item => foldRel(item.path) === foldRel(parsed.path))) {
          throw this.evidenceRefHint(changeId, ref, `file ${parsed.path} is not in this delivery.`)
        }
      }
      const writerIds = allRuns.filter(run => run.kind !== 'review' && scopeWrites(run.writeScope)).map(run => run.id)
      const listedRuns = jsonArray(args.run_ids)?.map(item => String(item))
      const runIds = listedRuns ?? writerIds
      const refreshedReview = openReview ? this.store.work.run(openReview.id) : undefined
      recorded = await this.recordWorkVerification(
        changeId,
        checks,
        runIds,
        refreshedReview
          ? {
              inputRef: expectedRef,
              inputRevision: expectedRevision,
              reviewRunId: refreshedReview.id,
              reviewerSessionId: typeof args.session_id === 'string' ? args.session_id : refreshedReview.sessionId,
              subject,
            }
          : {
              inputRef: expectedRef,
              inputRevision: expectedRevision,
              subject,
            },
      )
    } finally {
      this.pendingArtifacts.delete(subject.artifactRef)
    }
    if (!('id' in recorded)) throw new DotError('dot/invalid', verifyRefusal(recorded.message))
    if (recorded.verdict !== 'accept' || !recorded.subjectKey) {
      return JSON.stringify({ id: recorded.id, verdict: recorded.verdict, inputRef: recorded.inputRef, subjectKey: recorded.subjectKey })
    }
    const latest = this.store.work.change(changeId)
    if (!latest || latest.currentInputRef !== expectedRef || latest.currentRevision !== expectedRevision) {
      throw new DotError('dot/invalid', `input moved during closeout of ${expectedRef}@${expectedRevision}. Read it again. Nothing was accepted.`)
    }
    const needsHumanDecision = latest.oversight?.requested
      && latest.oversight.inputRef === expectedRef
      && latest.oversight.inputRevision === expectedRevision
      && (latest.oversight.decision?.result !== 'accept'
        || latest.oversight.decision.verificationId !== recorded.id
        || latest.oversight.decision.subjectKey !== recorded.subjectKey)
    if (needsHumanDecision) {
      return this.decideFromTool({
        task_id: changeId,
        verification_id: recorded.id,
        expected_input_revision: expectedRevision,
        expected_subject_key: recorded.subjectKey,
      })
    }
    const accepted = await this.acceptWork(changeId, recorded.id, expectedRef, recorded.subjectKey, 'tool', {
      expectedInputRevision: expectedRevision,
      expectedVerificationId: recorded.id,
    })
    if (!('id' in accepted)) throw new DotError('dot/invalid', accepted.message)
    return `accepted ${changeId} at ${accepted.closeout?.subjectKey ?? recorded.subjectKey}`
  }

  /** The human card settles a work review. A model tool call cannot record this as the user. */
  async answerWorkReview(id: string, allow: boolean): Promise<string> {
    const view = this.pending.get(id)
    if (!view?.detail) throw new DotError('dot/unknown-request', `work review ${id} is no longer pending`)
    let binding: { changeId?: string; inputRevision?: number; verificationId?: string; subjectKey?: string }
    try { binding = JSON.parse(view.detail) as typeof binding } catch { throw new DotError('dot/invalid', `work review ${id} is not bound`) }
    if (!binding.changeId || binding.inputRevision === undefined || !binding.verificationId || !binding.subjectKey) {
      throw new DotError('dot/invalid', `work review ${id} is not bound`)
    }
    // Claim the pending answer before any write. A withdrawal or another answer that already won leaves no decision.
    if (!this.pending.answer(id, { kind: 'approval', allow })) throw new DotError('dot/unknown-request', `work review ${id} is no longer pending`)
    const noted = await this.store.work.noteOversight(binding.changeId, {
      result: allow ? 'accept' : 'reject',
      verificationId: binding.verificationId,
      subjectKey: binding.subjectKey,
      source: 'user',
      expectedInputRevision: binding.inputRevision,
    }, this.now())
    if (!('id' in noted)) throw new DotError('dot/invalid', noted.message)
    this.queueDecisionWake(noted)
    return `user ${allow ? 'accepted' : 'rejected'} ${binding.changeId}`
  }

  private makeNoticeBatch(dotSessionId: string, kind: NoticeBatch['kind'], notices: readonly Notice[]): NoticeBatch | undefined {
    const refs: NoticeBatchRef[] = []
    const seen = new Set<string>()
    for (const notice of notices) {
      if (!notice.wakeKey) continue
      if (notice.kind === 'inbox') {
        const key = `inbox\0${notice.wakeKey}`
        const count = this.inbox.get(notice.wakeKey)?.count
        if (!seen.has(key)) {
          seen.add(key)
          refs.push({ kind: 'inbox', id: notice.wakeKey, ...(count !== undefined ? { count } : {}) })
        }
        continue
      }
      const parts = notice.wakeKey.split('\0')
      if (parts.length === 4 && parts.every(part => part.length > 0)) {
        const key = `decision\0${notice.wakeKey}`
        if (!seen.has(key)) { seen.add(key); refs.push({ kind: 'decision', key: notice.wakeKey }) }
      }
    }
    if (notices.length === 0) return undefined
    return { id: `notice-batch-${randomUUID()}`, dotSessionId, notices: [...notices], refs, kind, at: this.now() }
  }

  /** Ack durable refs proven read. Inbox rows that merged newer events while the batch was in flight stay pending and are returned for requeueing. */
  private async ackNoticeRefs(refs: readonly NoticeBatchRef[]): Promise<readonly InboxRecord[]> {
    const inboxIds: string[] = []
    const merged: InboxRecord[] = []
    for (const ref of refs) {
      if (ref.kind !== 'inbox') continue
      const current = this.inbox.get(ref.id)
      if (current?.status === 'pending' && ref.count !== undefined && current.count !== ref.count) {
        merged.push(current)
        continue
      }
      inboxIds.push(ref.id)
    }
    if (inboxIds.length > 0) await this.inbox.markDelivered(inboxIds, this.now())
    for (const ref of refs) {
      if (ref.kind !== 'decision') continue
      const [changeId, verificationId, subjectKey, atText] = ref.key.split('\0')
      const at = Number(atText)
      if (!changeId || !verificationId || !subjectKey || !Number.isFinite(at)) continue
      await this.store.work.markDecisionNotified(changeId, { verificationId, subjectKey, at }, this.now())
    }
    return merged
  }

  /** Quiet inbox rows stay quiet when a read check holds their notice again. */
  private holdNotice(notice: Notice): void {
    const quiet = notice.kind === 'inbox' && notice.wakeKey !== undefined && this.inbox.get(notice.wakeKey)?.quiet === true
    this.batcher.hold(notice, quiet ? { quiet: true } : undefined)
  }

  /** Settle batches whose turn ended in this segment before any rollover decision. */
  private async settleNoticeReads(sessionId: string, events: readonly RawEvent[]): Promise<void> {
    for (const batch of this.noticeReads.forSession(sessionId)) {
      const outcome = readOutcome(events, batch.id, batch.at)
      if (outcome === 'pending') continue
      this.noticeReads.delete(batch.id)
      if (outcome === 'read') {
        this.noticeReads.clearAttempts(batch.notices)
        const merged = await this.ackNoticeRefs(batch.refs).catch(error => {
          this.options.log?.(`dsh-dot: read notice was not marked delivered: ${messageOf(error)}`)
          return [] as readonly InboxRecord[]
        })
        for (const record of merged) this.queueInboxNotice(record)
      } else if (outcome === 'unread-wake') {
        const immediate: Notice[] = []
        const backoff: Notice[] = []
        const held: Notice[] = []
        for (const notice of this.liveNotices(batch.notices)) {
          const attempt = this.noticeReads.fail(notice)
          if (attempt === 1) immediate.push(notice)
          else if (attempt === 2) backoff.push(notice)
          else held.push(notice)
        }
        this.batcher.requeueUnread(immediate)
        this.batcher.requeueBackoff(backoff)
        for (const notice of held) this.holdNotice(notice)
      } else {
        for (const notice of this.liveNotices(batch.notices)) this.holdNotice(notice)
      }
    }
  }

  /** A segment is closed only after accounting; an unproven batch must not leak into the next segment. */
  private requeuePendingNoticeReads(sessionId: string): void {
    for (const batch of this.noticeReads.forSession(sessionId)) {
      this.noticeReads.delete(batch.id)
      this.batcher.requeueUnread(this.liveNotices(batch.notices))
    }
  }

  /** Restart recovery: durable refs in batches proven read are acknowledged instead of re-queued. */
  private async recoverNoticeReads(sessionId: string): Promise<void> {
    if (this.noticeReadScans.has(sessionId)) return
    const events = await this.host.readEvents(sessionId)
    this.noticeReadScans.add(sessionId)
    for (const batch of readBatches(events)) {
      if (readOutcome(events, batch.id) !== 'read') continue
      const merged = await this.ackNoticeRefs(batch.refs).catch(error => {
        this.options.log?.(`dsh-dot: recovered read notice was not marked delivered: ${messageOf(error)}`)
        return [] as readonly InboxRecord[]
      })
      for (const record of merged) this.queueInboxNotice(record)
      const inboxIds = new Set(batch.refs.filter(ref => ref.kind === 'inbox').map(ref => ref.id))
      const decisionKeys = new Set(batch.refs.filter(ref => ref.kind === 'decision').map(ref => ref.key))
      this.batcher.dropWhere(notice => notice.wakeKey !== undefined && ((notice.kind === 'inbox' && inboxIds.has(notice.wakeKey)) || decisionKeys.has(notice.wakeKey)))
    }
  }

  /** A version-matched user decision wakes dot once. It does not call decide, accept, or reject, and it does not open a session. */
  private openedDot(sessionId: string): string {
    this.backfillManagedRetryHealth()
    void this.serial(async () => {
      if (this.closing || this.resetting || !this.isDot(sessionId)) return
      try { await this.recoverNoticeReads(sessionId) } catch (error) { this.options.log?.(`dsh-dot: notice read recovery failed: ${messageOf(error)}`) }
      if (this.closing || this.resetting || !this.isDot(sessionId)) return
      this.recoverDecisionWakes()
      this.recoverInbox()
    }).catch(error => this.options.log?.(`dsh-dot: notice read recovery failed: ${messageOf(error)}`))
    if (this.store.selfUpgrade) {
      void this.resolveSelfUpgrade().catch(error => this.options.log?.(`dsh-dot: self-upgrade marker check failed: ${messageOf(error)}`))
    }
    return sessionId
  }

  /**
   * Durable work that arrived or was left unqueued while dot was finishing her
   * turn re-queues at idle; recoverInbox and queueDecisionWake dedupe against
   * both the in-flight read ledger and the live batcher, so repeat idles stack
   * no duplicates. The wake flushes whatever the recheck queued.
   */
  private recheckUnreadNotices(sessionId: string): void {
    if (this.closing || this.resetting || !this.isDot(sessionId)) return
    this.recoverDecisionWakes()
    this.recoverInbox()
    this.batcher.wake()
  }

  private recoverDecisionWakes(): void {
    if (!this.store.dotSessionId) return
    for (const change of this.store.work.listChanges()) this.queueDecisionWake(change)
  }

  private queueDecisionWake(change: ChangeRecord): void {
    const decision = change.oversight?.decision
    const oversight = change.oversight
    if (!decision?.verificationId || !decision.subjectKey || !oversight) return
    if (decision.notifiedAt !== undefined || change.closeout) return
    if (oversight.inputRef !== change.currentInputRef || oversight.inputRevision !== change.currentRevision) return
    const dot = this.store.dotSessionId
    if (!dot) return
    const key = `${change.id}\0${decision.verificationId}\0${decision.subjectKey}\0${decision.at}`
    if (this.noticeReads.carriesDecision(key) || this.batcher.some(notice => notice.wakeKey === key)) return
    const reviewRunId = this.store.work.verification(decision.verificationId)?.reviewRunId
    const next = decision.result === 'accept'
      ? `call action=closeout with task_id=${change.id}, expected_input_ref=${oversight.inputRef} and expected_input_revision=${oversight.inputRevision}`
      : reviewRunId
        ? `call action=reject with task_id=${change.id}, review_run_id=${reviewRunId} and expected_input_revision=${oversight.inputRevision}, then dispatch rework`
        : 'revise the input with action=revise if the requirements changed, or dispatch a role=rework run, then closeout with fresh checks'
    this.notify({
      sessionId: dot,
      kind: 'task-human',
      wakeKey: key,
      at: this.now(),
      text: `${change.id} user ${decision.result} is already recorded for verification ${decision.verificationId}, subject ${decision.subjectKey}, input ${oversight.inputRef}@${oversight.inputRevision}. Do not call decide again and do not answer this pending request again. Next, ${next}. This wake does not accept, reject, or open a session.`,
    })
  }

  /** Pending inbox rows re-queue one notice each after a restart, like undelivered wakes do. */
  private recoverInbox(): void {
    for (const record of this.inbox.list()) {
      if (record.status === 'pending' && !this.noticeReads.carriesInbox(record.id)) this.queueInboxNotice(record)
    }
  }

  private queueInboxNotice(record: InboxRecord): void {
    if (record.status !== 'pending' || this.noticeReads.carriesInbox(record.id)) return
    const matches = (item: Notice) => item.kind === 'inbox' && item.wakeKey === record.id
    if (this.batcher.some(matches)) return
    const sessionId = this.store.dotSessionId ?? ''
    const notice = this.inboxNoticeFor(record)
    const item: Notice = {
      sessionId,
      kind: 'inbox',
      wakeKey: record.id,
      at: this.now(),
      text: notice.text,
      display: { kind: 'inbox', sessionId, summary: notice.display },
    }
    if (record.quiet === true) this.batcher.hold(item, { quiet: true })
    else this.notify(item)
  }

  /** Continue one reserved run. Omitting access does not choose a different run, and it does not lower that run's scope. */
  private pickReserved(changeId: string, role: 'work' | 'rework' | 'review', input: { readonly runId?: string; readonly paths?: string }): RunRecord | undefined {
    const open = this.store.work.listRuns().filter(run => run.changeId === changeId && run.kind === role && !['completed', 'failed', 'stopped'].includes(run.phase))
    const reservedRuns = open.filter(run => run.phase === 'reserved')
    const wanted = input.paths ? pathScope(input.paths) : undefined
    if (input.runId) {
      const named = reservedRuns.find(run => run.id === input.runId)
      if (!named) throw new DotError('dot/invalid', `${input.runId} is not a reserved run on ${changeId}`)
      if (wanted && wanted.length > 0 && !samePathList(named, wanted)) {
        throw new DotError('dot/invalid', `${input.runId} was reserved with a different path list. Pass that run's full {path, type} list. A relative path is the same file as its absolute path under the change directory. Example: ${WRITE_PATHS_EXAMPLE}.`)
      }
      return named
    }
    if (wanted && wanted.length > 0) {
      const matches = reservedRuns.filter(run => samePathList(run, wanted))
      if (matches.length > 1) throw new DotError('dot/invalid', `${changeId} has ${matches.length} reserved runs for that scope`)
      if (matches.length === 1) return matches[0]
      const writers = open.filter(run => scopeWrites(run.writeScope))
      if (writers.length > 0) throw new DotError('dot/invalid', `${changeId} has no reserved run for that scope. Pass that run's full {path, type} list. Example: ${WRITE_PATHS_EXAMPLE}.`)
      return undefined
    }
    if (reservedRuns.length === 1) return reservedRuns[0]
    if (open.length > 0) {
      throw new DotError('dot/invalid', reservedRuns.length > 1
        ? `${changeId} has ${reservedRuns.length} reserved runs; name the run or its paths`
        : `${changeId} already has ${open.length} open runs`)
    }
    return undefined
  }

  /**
   * Release one reservation this start created, and only while the book still says it never reached the host.
   * claimSession marks creation inflight before any host find or create, and releaseUnsent repeats that check.
   * A host lookup is not required, and a failed lookup must not keep the scope.
   */
  private async releaseFreshReservation(runId: string): Promise<boolean> {
    const ready = (run: RunRecord | undefined): run is RunRecord => {
      if (!run || run.phase !== 'reserved' || run.creation !== 'intent' || run.actionClaim || run.sessionId) return false
      return !run.deliveries.some(item => item.status === 'accepted' || item.status === 'unknown' || item.hostRequestId !== undefined)
    }
    if (!ready(this.store.work.run(runId))) return false
    const prepared = await this.store.work.prepareFinish(runId, 'failed', this.now())
    if (!prepared.ok) return false
    const released = await this.store.work.releaseUnsent(runId, prepared.updatedAt, this.now())
    return released.ok === true
  }

  private async startWorkSession(input: { workspaceId?: string; cwd?: string; title: string; instruction: string; startFromWorkOrder?: boolean; goal?: string; model?: string; taskId?: string; role?: RunKind; access?: RunAccess; priority?: ChangePriority; preset?: string; checkOnly?: boolean; paths?: string; runId?: string; expectedInputRevision?: number; stepRefs?: readonly string[]; origin?: RunOrigin; taskMerge?: TaskMerge & { branch: string; lineLimit: number } }): Promise<string> {
    const role = input.role ?? 'work'
    if (role !== 'work' && role !== 'rework' && role !== 'review') throw new DotError('dot/invalid', 'invalid role')
    let changeId = input.taskId
    if (!changeId && input.runId) {
      const named = this.store.work.run(input.runId)
      if (!named || named.phase !== 'reserved' || named.kind !== role) {
        throw new DotError('dot/invalid', named ? `${input.runId} is not a reserved ${role} run` : `unknown run ${input.runId}`)
      }
      changeId = named.changeId
    }
    let change = changeId ? this.store.work.change(changeId) : undefined
    if (changeId && !change) throw new DotError('dot/invalid', `unknown change ${changeId}`)
    if (input.expectedInputRevision !== undefined && input.expectedInputRevision !== change?.currentRevision) {
      throw new DotError('dot/stale', `dispatch expected revision ${input.expectedInputRevision}, but the current revision is ${change?.currentRevision ?? 'missing'}`)
    }
    const workspace = input.workspaceId ? this.host.listWorkspaces().find(row => row.id === input.workspaceId) : undefined
    if (input.workspaceId && !workspace) throw new DotError('dot/unknown-workspace', `no workspace ${input.workspaceId}`)
    // action=check reports the planned scope's conflicts only; it creates nothing.
    if (input.checkOnly) {
      const cwd = change?.cwd ?? workspace?.path ?? input.cwd ?? (await this.homeWorkspace()).path
      if (!cwd || !isAbsolute(cwd)) throw new DotError('dot/invalid', 'directory must be absolute')
      const paths = input.paths && change?.isolation ? this.worktreeScopePaths(cwd, input.paths) : input.paths
      const candidate = plannedOccupant(cwd, plannedScope(role, input.access, paths, cwd), this.rootHint(cwd))
      return (await this.scopeReport(cwd, change?.id ?? '', candidate)).text
    }
    let paths = input.paths
    if (!change) {
      const cwd = workspace?.path ?? input.cwd ?? (await this.homeWorkspace()).path
      if (!cwd || !isAbsolute(cwd)) throw new DotError('dot/invalid', 'directory must be absolute')
      const goal = input.goal?.trim() || input.instruction.trim()
      if (!goal) throw new DotError('dot/invalid', 'instruction must be non-empty')
      // A write dispatch gets the same forced isolation an explicit create does.
      const worktree = input.access === 'write' && this.selfIsolation(cwd) === 'worktree'
        ? await this.taskWorktreeFor(cwd)
        : undefined
      try {
        if (worktree !== undefined && paths) {
          paths = this.worktreeScopePaths(worktree.cwd, this.remapSelfScopePaths(cwd, worktree.cwd, paths, true))
          this.checkWriteScopeLinks(worktree.cwd, plannedScope(role, input.access, paths, worktree.cwd))
        }
        change = await this.store.work.createChange({
          title: input.title,
          cwd: worktree?.cwd ?? cwd,
          goal,
          requirements: [{ requirementRef: 'goal', text: goal, required: true }],
          requirementsFromGoal: true,
          ...(worktree !== undefined ? {
            isolation: {
              kind: 'worktree' as const, repoRoot: worktree.repoRoot, worktree: worktree.worktree,
              branch: worktree.branch, baseSha: worktree.baseSha, state: 'active' as const, at: this.now(),
            },
          } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          at: this.now(),
        })
      } catch (error) {
        if (worktree !== undefined) {
          await removeTaskWorktree({ repoRoot: worktree.repoRoot, worktree: worktree.worktree, branch: worktree.branch, baseSha: worktree.baseSha }, this.git()).catch(() => undefined)
        }
        throw error
      }
      changeId = change.id
      void this.pruneWorkArtifactsIfNeeded()
    } else if (paths && role !== 'review' && input.access === 'write' && change.isolation?.kind === 'worktree') {
      const self = this.options.selfInstall
      if (self?.mode === 'linked' && this.sameRealPath(change.isolation.repoRoot, self.root)) {
        paths = this.remapSelfScopePaths(change.isolation.repoRoot, change.isolation.worktree, paths, true)
      }
    }
    if (paths && role !== 'review' && change.isolation) paths = this.worktreeScopePaths(change.cwd, paths)
    // Each revision gets the same limit; only the recovery advice depends on history.
    if (role !== 'review') {
      const failed = this.store.work.failedRounds(change.id)
      if (failed >= FAILED_ROUND_LIMIT) {
        const recovery = this.store.work.hasExhaustedEarlierInput(change.id, FAILED_ROUND_LIMIT)
          ? 'An earlier revision of this task also reached the limit. Ask the human one question with one recommended next step and wait for their decision.'
          : 'Change your approach without asking the human: use action=revise to start a fresh revision for the same goal, then retry with a new plan, a different allowed model, or a smaller work order. Do not weaken the requirements.'
        throw new DotError('dot/invalid', `${change.id} has ${failed} failed rounds on ${change.currentInputRef}@${change.currentRevision}. No more writer runs on this revision. ${recovery}`)
      }
    }
    const preset = this.taskPreset(await this.taskPresetCatalog(), input.preset)
    const model = await this.taskModel(input.model)
    const selected = input.taskMerge ? undefined : this.pickReserved(change.id, role, { runId: input.runId, paths })
    if (selected && input.expectedInputRevision !== undefined && selected.inputRef !== change.currentInputRef) {
      throw new DotError('dot/stale', `${selected.id} is reserved on an earlier input; it cannot be used for this revision`)
    }
    if (selected && input.access === 'write' && !scopeWrites(selected.writeScope)) {
      throw new DotError('dot/invalid', `${selected.id} is read-only, so access "write" does not start it. Reserve a write run with access "write" and paths covering the files. Example: paths ${WRITE_PATHS_EXAMPLE}. This run was not started.`)
    }
    if (!selected && role !== 'review' && input.access !== 'write' && paths && pathScope(paths)?.length) {
      throw new DotError('dot/invalid', `these paths are a write scope, so access must be "write", not "${input.access ?? 'read'}". Example: access "write", paths ${WRITE_PATHS_EXAMPLE}. The run was not started.`)
    }
    let scope = selected ? selected.writeScope : plannedScope(role, input.access, paths, change.cwd)
    // Changes older than the self-checkout guard can still name dot's live
    // checkout; their write runs stop here, before any reservation is taken.
    if (role !== 'review' && this.selfRunBlocked(change, selected, scope)) {
      throw new DotError('dot/self', change.isolation?.kind === 'worktree'
        ? `${change.id} targets dot's own live checkout in its write scope, so no write run starts on it.`
        : `${change.id} targets dot's own live checkout without isolation, so no write run starts on it. Create a new task for this work; it runs in a git worktree.`)
    }
    let report = await this.scopeReport(change.cwd, change.id, selected ? occupantOf(selected) : plannedOccupant(change.cwd, scope, this.rootHint(change.cwd)))
    let isolationNote = ''
    if (role !== 'review' && scopeWrites(scope) && report.humanRunning && !change.isolation) {
      if (selected || this.store.work.listRuns().some(run => run.changeId === change!.id)) {
        throw new DotError('dot/locked', `${report.text}\nKeep this task's existing runs and evidence in place. Use a separate task with isolation=worktree for the remaining work if committed files are enough.`)
      }
      const original = change
      const worktree = await this.taskWorktreeFor(original.cwd).catch(error => {
        throw new DotError('dot/locked', `${report.text}\n${messageOf(error)}. Ask the human for one recommended next step; do not dispatch in the shared directory.`)
      })
      try {
        if (paths) paths = this.worktreeScopePaths(worktree.cwd, this.remapSelfScopePaths(original.cwd, worktree.cwd, paths, true))
        scope = plannedScope(role, input.access, paths, worktree.cwd)
        this.checkWriteScopeLinks(worktree.cwd, scope)
        this.assertOpen()
        const moved = await this.store.work.isolateUnstartedChange(original, worktree.cwd, {
          kind: 'worktree', repoRoot: worktree.repoRoot, worktree: worktree.worktree,
          branch: worktree.branch, baseSha: worktree.baseSha, state: 'active', at: this.now(),
        })
        if (!('id' in moved)) throw new DotError('dot/locked', moved.message)
        change = moved
      } catch (error) {
        await removeTaskWorktree(worktree, this.git()).catch(() => undefined)
        throw error
      }
      report = await this.scopeReport(change.cwd, change.id, plannedOccupant(change.cwd, scope, this.rootHint(change.cwd)))
      isolationNote = `\nA human session is running in the original checkout. Using isolated worktree ${worktree.worktree} on ${worktree.branch}; it starts from committed files only. Tell the human which worktree you used.`
    } else if (role !== 'review') this.checkWriteScopeLinks(change.cwd, scope)
    if (scopeWrites(scope) && report.blocked) throw new DotError('dot/locked', report.text)
    const note = isolationNote + (report.text === 'Directory lock is available.' ? '' : `\n${report.text}`)
    let createdHere = false
    let runId = selected?.id
    if (!runId) {
      const reserved = await this.reserveFromTool(
        { task_id: changeId, role, access: input.access ?? 'read', ...(paths ? { paths } : {}), ...(input.stepRefs ? { step_refs: input.stepRefs } : {}) },
        input.origin, change,
      )
      runId = reserved.runId
      createdHere = true
    }
    // Every write run publishes its pre-write baseline before the first prompt.
    const currentRun = this.store.work.run(runId)
    if (currentRun && scopeWrites(currentRun.writeScope) && currentRun.baselineRefs.length === 0) {
      let failure: string | undefined
      try {
        const published = await this.captureWorkBaseline(runId)
        if (!('applied' in published) || !published.applied) {
          const msg = 'message' in published ? published.message : ''
          failure = msg || 'baseline was not published'
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : ''
        failure = msg || 'baseline capture failed'
      }
      if (failure !== undefined) {
        const released = createdHere ? await this.releaseFreshReservation(runId) : false
        const kept = !createdHere
          ? `${runId} was already reserved and still holds its scope so the baseline can be retried.`
          : released
            ? `${runId} was released because this start created it and it had not launched.`
            : `${runId} was not released because it is no longer an unsent reservation. It still holds its scope.`
        throw new DotError('dot/baseline', `baseline for ${runId} on ${changeId} was not published, so nothing was started: ${failure}. ${kept} ${changeId} was not cancelled.`)
      }
    }
    const instruction = input.instruction.trim()
    if (!instruction && !input.startFromWorkOrder) return `reserved ${runId} on ${changeId}${note}`
    const live = this.store.work.run(runId)
    const material = live ? this.store.work.input(live.inputRef) : undefined
    if (!live || !material) throw new DotError('dot/invalid', `unknown run ${runId}`)
    const brief = renderBrief({
      changeId: live.changeId,
      title: this.store.work.change(live.changeId)?.title ?? change.title,
      input: material,
      run: live,
      notes: instruction,
      ...(change.isolation?.kind === 'worktree' ? { isolation: change.isolation } : {}),
    })
    if (input.taskMerge) this.taskMerges.set(runId, input.taskMerge)
    const launched = await this.launchWorkRun(runId, brief, preset.named ? preset.id : undefined, model).finally(() => {
      if (input.taskMerge && this.store.work.run(runId)?.phase === 'reserved') this.taskMerges.delete(runId)
    })
    if (!launched.ok) return `reserved ${runId} on ${changeId}; not started: ${launched.message}${note}`
    return `started ${runId} on ${changeId}${note}`
  }

  /** The one input a never-revised change has; omitted expected-input fields mean it. */
  private soleInput(changeId: string | undefined): { readonly inputRef: string; readonly inputRevision: number } | undefined {
    if (!changeId) return undefined
    const inputs = this.store.work.inputsFor(changeId)
    const only = inputs.length === 1 ? inputs[0] : undefined
    return only && only.revision === 1 ? { inputRef: only.id, inputRevision: only.revision } : undefined
  }

  private soleInputRevision(changeId: string): number | undefined {
    return this.soleInput(changeId)?.inputRevision
  }

  /** Other changes block only where their write scope actually overlaps. This change's runs are not a lock on themselves. */
  private async scopeReport(cwd: string, exceptChangeId: string, candidate?: Occupant): Promise<{ readonly text: string; readonly blocked: boolean; readonly humanRunning: boolean }> {
    let rows: Awaited<ReturnType<DotHost['listSessions']>> | undefined
    try { rows = await this.host.listSessions(AbortSignal.timeout(20_000), { fresh: true }) } catch { rows = undefined }
    const others = this.store.work.occupying().filter(run => run.changeId !== exceptChangeId)
    const conflicting = candidate
      ? others.filter(run => occupantsConflict(candidate, occupantOf(run)))
      : others.filter(run => run.writeScope.kind === 'workspace-exclusive' && (directoriesConflict(run.cwd, cwd) || (run.workspaceRoot !== '' && directoriesConflict(run.workspaceRoot, cwd))))
    const exclusive = conflicting.filter(run => run.writeScope.kind === 'workspace-exclusive')
    const paths = conflicting.filter(run => run.writeScope.kind === 'paths')
    const humans = (rows ?? []).filter(row => !row.archived && !row.subagent && !row.blank && !this.isDot(row.sessionId) && !this.store.work.sessionRun(row.sessionId) && !!row.cwd && directoriesConflict(row.cwd, cwd))
    const lines: string[] = []
    if (rows === undefined) lines.push('Host sessions could not be listed.')
    if (exclusive.length) lines.push(`Directory locked by ${exclusive.map(run => run.id).join(', ')}`)
    if (paths.length) lines.push(`Path reservations: ${paths.map(run => run.id).join(', ')}`)
    if (humans.length) lines.push(`Other sessions in this directory:\n${humans.map(row => `- ${row.sessionId} ${row.running ? 'RUNNING' : 'idle'}`).join('\n')}`)
    const humanRunning = humans.some(row => row.running)
    const blocked = rows === undefined || exclusive.length > 0 || paths.length > 0 || humanRunning
    return { text: lines.length ? lines.join('\n') : 'Directory lock is available.', blocked, humanRunning }
  }

  /** Resolve one scope against the workspace root, and refuse anything that leaves it. */
  private scopeTarget(root: string, scopePath: string, outputRoot = root): string {
    try { return snapshotScopeTarget(root, scopePath, process.platform, outputRoot) } catch (error) {
      throw new DotError('dot/invalid', error instanceof Error ? error.message : 'scope could not be resolved')
    }
  }

  private checkWriteScopeLinks(root: string, scope: WriteScope, approvedSymlinks?: ReadonlySet<string>): void {
    if (scope.kind !== 'paths') return
    const targets = approvedSymlinks
      ? this.deliveryTargets(root, scope.paths, root)
      : scope.paths.map(item => [item, this.scopeTarget(root, item.path)] as const)
    const dirs = approvedSymlinks?.size
      ? [...targets].filter(([item]) => item.type === 'directory').map(([, target]) => target)
      : []
    for (const [item, target] of targets) {
      if (item.type === 'file' && approvedSymlinks?.has(foldRel(relativePath(root, target)))
        && dirs.some(dir => dir !== target && isSameOrChildPath(dir, target))) continue
      if (isSnapshotSymlinkPlaceholder(root, target)) {
        throw new DotError('dot/invalid', `refusing an explicit symlink scope at ${target}; scope the link's parent directory instead`)
      }
    }
  }

  private deliveryTargets<T extends { readonly path: string; readonly type: 'file' | 'directory' }>(
    root: string, scopes: readonly T[], outputRoot: string,
  ): Map<T, string> {
    const targets = new Map(scopes.map(scope => [scope, this.scopeTarget(root, scope.path, outputRoot)]))
    const dirs = [...targets].filter(([scope]) => scope.type === 'directory').map(([, target]) => target)
    let gitlinks: ReadonlySet<string> | undefined
    for (const [scope, target] of targets) {
      if (scope.type !== 'file' || !dirs.some(dir => dir !== target && isSameOrChildPath(dir, target))) continue
      try { lstatSync(target) } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
        if (code === 'ENOENT') {
          gitlinks ??= snapshotGitlinkPaths(outputRoot)
          if (gitlinks.has(foldRel(relativePath(outputRoot, target)))) continue
        }
        targets.delete(scope)
      }
    }
    return targets
  }

  /**
   * The id of this attempt. An existing manifest is a failed or finished snapshot
   * and stays where it is; the next attempt gets a new id. No manifest means the
   * previous save stopped early, so this attempt finishes that same directory.
   */
  private nextBaselineArtifact(runId: string, revision: number): string {
    const stem = artifactName(`base-${runId}-${revision}`)
    if (!stem) throw new DotError('dot/invalid', `${runId} has no baseline id`)
    let id = stem
    let attempt = 2
    while (this.pendingArtifacts.has(id) || existsSync(join(this.options.homeDir, 'artifacts', id, 'manifest.json'))) {
      const next = artifactName(`${stem}-a${attempt}`)
      if (!next || next === id) throw new DotError('dot/invalid', `${runId} has too many failed baseline attempts`)
      id = next
      attempt += 1
      if (attempt > 40) throw new DotError('dot/invalid', `${runId} has too many failed baseline attempts`)
    }
    return id
  }

  /** A baseline is valid only when the snapshot's captured files match the live scope. */
  private confirmBaseline(run: RunRecord, artifactRef: string): WorkRefusal | undefined {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(artifactRef) || artifactRef === '.' || artifactRef === '..') {
      return { ok: false, code: 'baseline', message: `artifact ${artifactRef} is not a single relative id` }
    }
    try {
      const manifest = readManifest(join(this.options.homeDir, 'artifacts', artifactRef))
      const captured = baselineCaptures(run, manifest)
      if (!captured.ok) return { ok: false, code: 'baseline', message: captured.reason }
      return undefined
    } catch {
      return { ok: false, code: 'baseline', message: `artifact ${artifactRef} is missing or incomplete` }
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new DotError('dot/disposed', 'dot is shutting down'))
    const run = this.lane.then(() => { this.assertOpen(); return work() })
    this.lane = run.catch(() => undefined)
    return run
  }

  /** Record the latest core settings values after a mutation; several mutations coalesce and a revert cancels the pending update. */
  private async noteCoreSettingsChanged(): Promise<void> {
    const snapshot = coreSettingsSnapshot(this.store.settings)
    const baseline = this.acknowledgedCoreSettings ?? this.startupCoreSettings
    if (sameCoreSettings(snapshot, baseline)) {
      this.pendingSettingsUpdate = undefined
      return
    }
    // Legacy rows start without an acknowledgement. Persist the pre-change
    // baseline only when the first core difference appears, so a restart before
    // delivery can still compare it with the then-current settings.
    if (this.store.coreSettingsAcknowledged === undefined) {
      try { await this.store.setCoreSettingsAcknowledged(baseline) } catch (error) {
        this.options.log?.(`dsh-dot: core settings acknowledgement baseline was not persisted: ${messageOf(error)}`)
      }
    }
    this.pendingSettingsUpdate = { snapshot, block: settingsUpdateBlock(this.store.settings) }
  }

  /** Bind the pending block to the session chosen for this delivery; a rollover simply rebinds it on the next attempt. */
  private settingsUpdateForDelivery(sessionId: string): PendingSettingsUpdate | undefined {
    const pending = this.pendingSettingsUpdate
    if (!pending) return undefined
    this.pendingSettingsUpdate = { ...pending, sessionId }
    return this.pendingSettingsUpdate
  }

  private async acknowledgeSettingsUpdate(delivered: PendingSettingsUpdate): Promise<void> {
    if (this.pendingSettingsUpdate !== delivered) return
    try { await this.store.setCoreSettingsAcknowledged(delivered.snapshot) } catch (error) {
      // The model already received the values. Keep the update pending so the
      // next natural delivery may repeat it rather than dropping it silently.
      this.options.log?.(`dsh-dot: core settings acknowledgement was not persisted: ${messageOf(error)}`)
      return
    }
    this.pendingSettingsUpdate = undefined
    this.acknowledgedCoreSettings = delivered.snapshot
  }

  /** dot's session for the next delivery: moved to a new segment first when one is due. */
  private async ready(): Promise<string> {
    const dot = await this.ensureDot()
    let reason: RolloverReason | undefined
    try { reason = await this.dueBeforeDelivery(dot) } catch (error) {
      this.options.log?.(`dsh-dot: segment check failed: ${messageOf(error)}`)
    }
    const current = reason ? await this.rollover(dot, reason) : dot
    this.applyModel(current)
    return current
  }

  /** A segment keeps the model it started with; one that still waits to be left is not switched under it. */
  private applyModel(dot: string): void {
    const frozen = this.store.segment?.model
    if (frozen === undefined || frozen === this.host.modelKey()) {
      this.ensureDotFailure = undefined
      this.host.syncModel(dot)
    }
  }

  /** Persona, model, agreements, cognition and capability grants as a segment starting now would freeze them. */
  private async frozen(sessionId?: string): Promise<Pick<Segment, 'persona' | 'model' | 'agreements' | 'cognition' | 'capabilities'>> {
    const model = this.host.modelKey()
    // The record freezes the grants the apply actually resolved: a grant saved
    // while the apply awaited the bundle scan must surface as a mismatch later.
    const capabilities = this.options.capabilities?.appliedSignature(sessionId)
      ?? this.options.capabilities?.signature()
    return {
      persona: personaSection(this.store.settings, this.locale),
      ...model ? { model } : {},
      agreements: agreementsSection(this.store.agreementEntries),
      cognition: cognitionSection(this.store.cognitionEntries, this.cognitionPromptEntries),
      ...capabilities !== undefined ? { capabilities } : {},
    }
  }

  /** Agreements block for a prompt that no segment record covers yet. */
  currentAgreementsBlock(): string { return agreementsSection(this.store.agreementEntries) }

  /** Cognition block for a prompt that no segment record covers yet. */
  currentCognitionBlock(): string { return cognitionSection(this.store.cognitionEntries, this.cognitionPromptEntries) }

  private repliedInEvents(events: readonly RawEvent[]): { readonly replied: boolean; readonly lastReplyAt?: number } {
    let replied = false
    let lastReplyAt: number | undefined
    for (const event of events) {
      const result = event.data as { meta?: unknown; message?: { isError?: boolean } } | undefined
      const validCard = event.type === 'tool/result' && result?.message?.isError !== true && cardText(result?.meta) !== undefined
      if (event.type !== 'assistant/message' && !validCard) continue
      replied = true
      if (typeof event.time === 'number') lastReplyAt = event.time
    }
    return { replied, ...(lastReplyAt === undefined ? {} : { lastReplyAt }) }
  }

  private async refreezeIfUnreplied(dot: string): Promise<void> {
    const segment = this.store.segment
    if (!segment || segment.sessionId !== dot || this.host.isRunning(dot)) return
    if (typeof this.host.readEvents !== 'function') return
    const events = await this.host.readEvents(dot)
    if (this.repliedInEvents(events).replied) return
    const wanted = await this.frozen()
    const capChanged = (segment.capabilities ?? EMPTY_CAPABILITIES_SIGNATURE) !== (wanted.capabilities ?? EMPTY_CAPABILITIES_SIGNATURE)
    if (capChanged) await this.host.reapplyCapabilities?.(dot)
    if (segment.persona !== wanted.persona || capChanged) await this.store.refreezeSegment(await this.frozen(dot))
  }

  /**
   * Whether dot's segment has to end before the next message reaches it.
   * Only a running turn keeps the segment; unanswered cards remain asynchronous.
   */
  private async dueBeforeDelivery(dot: string): Promise<RolloverReason | undefined> {
    const segment = this.store.segment
    if (!segment || segment.sessionId !== dot || this.host.isRunning(dot)) return undefined
    const events = await this.host.readEvents(dot)
    const { replied, lastReplyAt } = this.repliedInEvents(events)
    // A recent cache ping also keeps the segment warm: the idle clock counts from it too.
    const lastActiveAt = Math.max(lastReplyAt ?? 0, this.lastKeepaliveAt?.sessionId === dot ? this.lastKeepaliveAt.at : 0)
    if (this.requestedSegment) return 'dot-requested'
    const wanted = await this.frozen()
    const seenAgreements = segment.agreementsSeen ?? segment.agreements ?? ''
    const seenCognition = segment.cognitionSeen ?? segment.cognition ?? ''
    const capChanged = (segment.capabilities ?? EMPTY_CAPABILITIES_SIGNATURE) !== (wanted.capabilities ?? EMPTY_CAPABILITIES_SIGNATURE)
    if (!replied) {
      // No request of this segment is cached yet, so it simply takes the current settings and blocks.
      if (capChanged) await this.host.reapplyCapabilities?.(dot)
      if (segment.persona !== wanted.persona || segment.model !== wanted.model
        || (wanted.agreements ?? '') !== (segment.agreements ?? '')
        || (wanted.cognition ?? '') !== (segment.cognition ?? '')
        || capChanged) await this.store.refreezeSegment(await this.frozen(dot))
      return undefined
    }
    const view = await this.host.dotContext(dot)
    return reasonBeforeDelivery({
      replied,
      now: this.now(),
      ...lastActiveAt > 0 ? { lastReplyAt: lastActiveAt } : {},
      ...view.usedTokens === undefined ? {} : { usedTokens: view.usedTokens },
      persona: wanted.persona,
      frozenPersona: segment.persona,
      ...wanted.model ? { model: wanted.model } : {},
      ...segment.model ? { frozenModel: segment.model } : {},
      agreements: wanted.agreements ?? '',
      seenAgreements,
      cognition: wanted.cognition ?? '',
      seenCognition,
      capabilities: wanted.capabilities,
      frozenCapabilities: segment.capabilities,
    }) ?? (() => {
      const afterTurn = reasonAfterTurn(view, handoffTokens(this.store.segment?.opening))
      return afterTurn === 'context-full' && this.contextFullStalls(dot, events) ? undefined : afterTurn
    })()
  }

  /** Sequence watermark of a session log: the last event's seq, or the row count when seqs are missing. */
  private seqMarkOf(events: readonly RawEvent[]): number {
    const last = events.at(-1)
    return typeof last?.seq === 'number' ? last.seq : events.length
  }

  /** Read-only half of a rollover: the log, the context view, and the slow handoff summary. Nothing mutates here. */
  private async prepareRollover(from: string, reason: RolloverReason, knownEvents?: readonly RawEvent[]): Promise<{
    readonly events: Awaited<ReturnType<DotHost['readEvents']>>
    readonly seqMark: number
    readonly fromContext: DotContextView | undefined
    readonly handoff: Handoff | undefined
    readonly summaryUsage: DotContextUsage | undefined
    readonly requestedFocus: string | undefined
  }> {
    const requestedFocus = reason === 'dot-requested' ? this.requestedSegment?.focus : undefined
    const live = reason !== 'lost'
    let events: Awaited<ReturnType<DotHost['readEvents']>> = knownEvents ? [...knownEvents] : []
    if (!knownEvents) try { events = await this.host.readEvents(from) } catch (error) {
      this.options.log?.(`dsh-dot: reading the log of ${from} failed: ${messageOf(error)}`)
    }
    const fromContext = live ? await this.host.dotContext(from).catch(() => undefined) : undefined
    let summaryUsage: DotContextUsage | undefined
    const handoff = await this.handoffFrom(from, live, events, fromContext?.contextWindow, usage => {
      summaryUsage = addUsage(summaryUsage, usage)
    })
    return { events, seqMark: this.seqMarkOf(events), fromContext, handoff, summaryUsage, requestedFocus }
  }

  /** Mutating half of a rollover: short enough to hold the serial lane. */
  private async commitRollover(from: string, reason: RolloverReason, prepared: {
    readonly events: Awaited<ReturnType<DotHost['readEvents']>>
    readonly seqMark: number
    readonly fromContext: DotContextView | undefined
    readonly handoff: Handoff | undefined
    readonly summaryUsage: DotContextUsage | undefined
    readonly requestedFocus: string | undefined
  }): Promise<string> {
    const { events, fromContext, handoff, summaryUsage, requestedFocus } = prepared
    const live = reason !== 'lost'
    await this.settleNoticeReads(from, events)
    // A turn that started while the note was being written keeps the segment; the next check moves it.
    if (live && this.host.isRunning(from)) return from
    this.requeuePendingNoticeReads(from)
    let sessionId: string
    try {
      sessionId = await this.host.createDot(this.options.homeDir, PRESET_ID)
    } catch (error) {
      if (!live) throw error
      this.options.log?.(`dsh-dot: dot stays in ${from}; a new session could not be started: ${messageOf(error)}`)
      return from
    }
    const at = this.now()
    const reminders = this.store.schedules
    const handoffOpening = openingText({
      ...handoff ? { handoff } : {},
      reason,
      ledger: ledgerSummary(this.store.list(), this.pending.list(), at, this.store.workLedger()),
      ...reminders.length > 0 ? { reminders: scheduleLines(reminders) } : {},
      previous: from,
      at,
    })
    const opening = requestedFocus ? `${handoffOpening}\n\nWhat you chose to focus on next: ${requestedFocus}` : handoffOpening
    const endedSegmentRaw = fromContext?.usage ?? usageFromEvents(events)
    const endedUsage = addUsage(netSegmentUsage(endedSegmentRaw, from, this.store.usageOffset), summaryUsage)
    this.host.handoffView?.(from, sessionId)
    await this.store.beginSegment({
      sessionId,
      startedAt: at,
      ...await this.frozen(sessionId),
      opening,
      ...handoff ? { handoff } : {},
      reason,
    }, { reason }, endedUsage)
    this.applyModel(sessionId)
    await this.host.releaseDot(from).catch(error => { this.options.log?.(`dsh-dot: could not release ${from}: ${messageOf(error)}`) })
    this.options.log?.(`dsh-dot: dot continues in ${sessionId} (${reason}${handoff ? `, ${handoff.tier} handoff` : ''}); before it was ${from}`)
    return sessionId
  }

  /**
   * Move dot's conversation into a fresh session that opens with a handoff.
   * In-lane prepare + commit for callers that need the new session id synchronously.
   * @returns the session dot is in afterwards: the old one when the move could not be made.
   */
  private async rollover(from: string, reason: RolloverReason, knownEvents?: readonly RawEvent[]): Promise<string> {
    const prepared = await this.prepareRollover(from, reason, knownEvents)
    return this.commitRollover(from, reason, prepared)
  }

  /**
   * Background rollover: the slow handoff summary is written outside the serial
   * lane, and only the short commit enters it. The commit re-validates the world
   * and the log watermark; a turn or a reset that intervened while the note was
   * being written abandons the move and the next idle check decides again.
   */
  private rolloverOffLane(from: string, reason: RolloverReason, events?: readonly RawEvent[]): Promise<string> {
    return this.track(async () => {
      const generation = this.resetGeneration
      const request = this.requestedSegment
      const prepared = await this.prepareRollover(from, reason, events)
      return this.serial(async () => {
        const abandon = (why: string): string => {
          this.options.log?.(`dsh-dot: rollover of ${from} deferred: ${why}`)
          return from
        }
        if (this.closing || this.resetting || this.resetGeneration !== generation) return abandon('the service was reset or closed while the handoff note was being written')
        if (!this.isDot(from) || this.store.segment?.sessionId !== from || this.host.isRunning(from)) return abandon('the segment moved on while the handoff note was being written')
        const fresh = await this.host.readEvents(from).catch(() => undefined)
        if (!fresh || this.seqMarkOf(fresh) !== prepared.seqMark) return abandon('the log advanced while the handoff note was being written')
        const next = await this.commitRollover(from, reason, { ...prepared, events: [...fresh] })
        if (next !== from && this.requestedSegment === request) this.requestedSegment = undefined
        return next
      })
    })
  }

  /** What the ended segment hands on: its own conversation joined with what it had been handed itself. */
  private async handoffFrom(
    sessionId: string,
    live: boolean,
    events: readonly Awaited<ReturnType<DotHost['readEvents']>>[number][],
    contextWindow?: number,
    onUsage?: (usage: DotContextUsage) => void,
  ): Promise<Handoff | undefined> {
    const carried = this.store.segment?.handoff
    const failed = (what: string) => (error: unknown) => { this.options.log?.(`dsh-dot: ${what} of ${sessionId} failed: ${messageOf(error)}`) }
    const rows: TranscriptRow[] = transcriptRows(events)
    return buildHandoff({
      rows,
      ...carried ? { carried } : {},
      ...contextWindow === undefined ? {} : { contextWindow },
      ...live ? { summarize: () => this.host.summarize(sessionId, SUMMARY_INSTRUCTION, SUMMARY_MAX_TOKENS, onUsage) } : {},
      onError: failed('the handoff note'),
    })
  }

  private assertTarget(sessionId: string): void {
    if (!sessionId.trim()) throw new DotError('dot/invalid', 'session_id must be non-empty')
    if (this.isDot(sessionId)) throw new DotError('dot/invalid', 'that is dot itself')
  }
}

/** Extract explicit working-directory overrides from JSON tool arguments so retargeted shell calls cannot masquerade as in-worktree commands. */
function githubRemoteRepo(url: string): string | undefined {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9_.-]*\/[a-z0-9_.-]+)$/i.exec(url)
  const repo = match?.[1]?.replace(/\.git$/i, '').toLowerCase()
  return repo && !/\/(?:\.|\.\.)?$/.test(repo) ? repo : undefined
}

function approvalArgCwds(rawArgs: string | undefined, baseCwd: string | undefined): readonly string[] | null {
  if (!rawArgs) return []
  let parsed: unknown
  try { parsed = JSON.parse(rawArgs) } catch { return [] }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  const row = parsed as Record<string, unknown>
  const dirs: string[] = []
  for (const key of ['workdir', 'cwd', 'workingDirectory', 'working_directory']) {
    if (!Object.hasOwn(row, key) || row[key] === undefined || row[key] === null) continue
    const value = row[key]
    if (typeof value !== 'string' || !value.trim()) return null
    if (baseCwd) { dirs.push(resolve(baseCwd, value)); continue }
    if (!isAbsolute(value)) return null
    dirs.push(value)
  }
  return dirs
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error'
}
