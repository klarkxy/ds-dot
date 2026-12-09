/**
 * Pure argument parsers, workspace occupant helpers, and projection adapters
 * for WorkBook (`Change` / `Run` / `Verification`), extracted from `service.ts`.
 */
import { normalize } from 'node:path'
import { detectWorkspaceRoot } from './git-root.ts'
import type { WorkIdleItem } from './idle-check.ts'
import type { WorkLedgerItem } from './ledger.ts'
import { DotError } from './dot-error.ts'
import {
  absoluteScopePath,
  canonicalPath,
  samePhysicalPath,
  workspaceIdentity,
  type Constraint,
  type Occupant,
  type Requirement,
  type RootHint,
  type RunRecord,
  type Scenario,
  type StepSpec,
  type WorkBook,
  type WriteScope,
} from './work.ts'

export const WRITE_PATHS_EXAMPLE = '[{"path":"site/note.txt","type":"file"}]'

export function artifactName(ref: string): string {
  const cleaned = ref.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 80)
  return cleaned === '.' || cleaned === '..' ? '' : cleaned
}

export function stepList(value: unknown): StepSpec[] {
  const rows = jsonArray(value)
  if (!rows) throw new DotError('dot/invalid', 'steps must be a JSON array of {stepRef, text}')
  return rows.map(row => {
    if (!row || typeof row !== 'object') throw new DotError('dot/invalid', 'steps must be objects')
    const item = row as { stepRef?: unknown; text?: unknown; covers?: unknown; after?: unknown }
    if (typeof item.stepRef !== 'string' || !item.stepRef || typeof item.text !== 'string' || !item.text) {
      throw new DotError('dot/invalid', 'steps must include stepRef and text')
    }
    const covers = refList(item.covers, 'covers')
    const after = refList(item.after, 'after')
    return {
      stepRef: item.stepRef,
      text: item.text,
      ...(covers ? { covers } : {}),
      ...(after ? { after } : {}),
    }
  })
}

export function requirementList(value: unknown): Requirement[] | undefined {
  const rows = jsonArray(value)
  if (!rows) return undefined
  return rows.map(row => {
    if (!row || typeof row !== 'object') throw new DotError('dot/invalid', 'requirements must be objects')
    const item = row as { requirementRef?: unknown; text?: unknown; required?: unknown; scenarios?: unknown }
    if (typeof item.requirementRef !== 'string' || !item.requirementRef || typeof item.text !== 'string' || typeof item.required !== 'boolean') {
      throw new DotError('dot/invalid', 'requirements must include requirementRef, text, and required')
    }
    const scenarios = scenarioList(item.scenarios)
    return {
      requirementRef: item.requirementRef,
      text: item.text,
      required: item.required,
      ...(scenarios ? { scenarios } : {}),
    }
  })
}

export function constraintList(value: unknown): Constraint[] | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && !value.trim()) return undefined
  const rows = jsonArray(value)
  if (!rows) throw new DotError('dot/invalid', 'constraints must be a JSON array of {constraintRef, text}')
  return rows.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new DotError('dot/invalid', 'constraints must be objects')
    const item = row as { constraintRef?: unknown; text?: unknown }
    if (typeof item.constraintRef !== 'string' || !item.constraintRef || typeof item.text !== 'string') {
      throw new DotError('dot/invalid', 'constraints must include constraintRef and text')
    }
    return { constraintRef: item.constraintRef, text: item.text }
  })
}

function scenarioList(value: unknown): Scenario[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new DotError('dot/invalid', 'scenarios must be an array of {scenarioRef, given?, when, then}')
  return value.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new DotError('dot/invalid', 'scenarios must be objects')
    const item = row as { scenarioRef?: unknown; given?: unknown; when?: unknown; then?: unknown }
    if (typeof item.scenarioRef !== 'string' || !item.scenarioRef || typeof item.when !== 'string' || typeof item.then !== 'string') {
      throw new DotError('dot/invalid', 'scenarios must include scenarioRef, when, and then')
    }
    if (item.given !== undefined && typeof item.given !== 'string') throw new DotError('dot/invalid', 'scenario given must be a string')
    return {
      scenarioRef: item.scenarioRef,
      when: item.when,
      then: item.then,
      ...(typeof item.given === 'string' ? { given: item.given } : {}),
    }
  })
}

function refList(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item.length === 0)) {
    throw new DotError('dot/invalid', `${label} must be an array of non-empty strings`)
  }
  return value
}

export function jsonArray(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return undefined
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    const prefix = arrayPrefix(value)
    if (prefix === undefined) return undefined
    try {
      const parsed = JSON.parse(prefix) as unknown
      return Array.isArray(parsed) ? parsed : undefined
    } catch { return undefined }
  }
}

function arrayPrefix(value: string): string | undefined {
  const start = value.search(/\S/)
  if (start < 0 || value[start] !== '[') return undefined
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = start; index < value.length; index++) {
    const char = value[index]!
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') { quoted = true; continue }
    if (char === '[') depth++
    else if (char === ']') {
      depth--
      if (depth === 0) {
        const end = index + 1
        return /^[\s\]}]*$/.test(value.slice(end)) ? value.slice(0, end) : undefined
      }
      if (depth < 0) return undefined
    }
  }
  return undefined
}

export function occupantOf(run: RunRecord): Occupant {
  return {
    id: run.id,
    cwd: run.cwd,
    workspaceRoot: run.workspaceRoot,
    exclusiveRoot: run.exclusiveRoot,
    uncertainBoundary: run.uncertainBoundary || (run.writeScope.kind === 'workspace-exclusive' && !run.workspaceRoot),
    writeScope: run.writeScope,
  }
}

export function plannedScope(role: 'work' | 'rework' | 'review', access: string | undefined, paths: string | undefined, cwd: string): WriteScope {
  if (role === 'review') return { kind: 'workspace-exclusive' }
  const listed = paths ? pathScope(paths) : undefined
  return { kind: 'paths', paths: listed ?? (access === 'write' ? [{ path: cwd, type: 'directory' as const }] : []) }
}

export function plannedOccupant(cwd: string, scope: WriteScope, hint?: RootHint): Occupant {
  const canonical = canonicalPath(cwd)
  const identity = workspaceIdentity(canonical, hint ?? detectWorkspaceRoot(cwd))
  return {
    id: 'next',
    cwd: canonical,
    workspaceRoot: identity.workspaceRoot,
    exclusiveRoot: identity.exclusiveRoot,
    uncertainBoundary: identity.uncertainBoundary,
    writeScope: scope,
  }
}

export function samePathList(run: RunRecord, paths: readonly { path: string; type: 'file' | 'directory' }[]): boolean {
  if (run.writeScope.kind !== 'paths' || run.writeScope.paths.length !== paths.length) return false
  const root = run.workspaceRoot || run.cwd
  const remaining = [...paths]
  for (const item of run.writeScope.paths) {
    const match = remaining.findIndex(candidate => {
      if (item.type !== candidate.type) return false
      try { return samePhysicalPath(normalize(absoluteScopePath(root, item.path)), normalize(absoluteScopePath(root, candidate.path))) }
      catch { return item.path === candidate.path }
    })
    if (match === -1) return false
    remaining.splice(match, 1)
  }
  return true
}

export function pathScope(value: unknown): { path: string; type: 'file' | 'directory' }[] | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && !value.trim()) return undefined
  const rows = jsonArray(value)
  if (!rows) throw new DotError('dot/invalid', `paths must be a JSON array of {path, type}. Example: ${WRITE_PATHS_EXAMPLE}. type is "file" or "directory".`)
  return rows.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new DotError('dot/invalid', `paths must include path and type on every entry. A bare path string is not an entry. Example: ${WRITE_PATHS_EXAMPLE}.`)
    }
    const item = row as { path?: unknown; type?: unknown }
    if (typeof item.path !== 'string' || !item.path || (item.type !== 'file' && item.type !== 'directory')) {
      throw new DotError('dot/invalid', `paths must include path and type on every entry. type is "file" or "directory", not ${JSON.stringify(item.type)}. Example: ${WRITE_PATHS_EXAMPLE}.`)
    }
    return { path: item.path, type: item.type }
  })
}

export function verifyRefusal(message: string): string {
  if (message.includes('no review run') || message.includes('is not a run of') || message.includes('reviewer session') || message.includes('review workspace') || message.includes('review cwd')) {
    return `${message} Use the review run and session for this change. Do not edit checks.`
  }
  if (message.includes('older input') || message.includes('current input') || message.includes('different input')) {
    return `${message} Read the current input and close out that version. Do not edit checks.`
  }
  return `${message} Do not edit checks to get past this.`
}

/** Project WorkBook changes for `ledgerSummary` (overview + segment handoffs). */
export function projectWorkLedger(book: WorkBook): WorkLedgerItem[] {
  const allRuns = book.listRuns()
  return book.listChanges().flatMap(change => {
    const view = book.workView(change.id)
    if (!view) return []
    const runs = allRuns.filter(run => run.changeId === change.id)
    const sessionIds = [...new Set(runs.flatMap(run => [run.sessionId, run.requestedSessionId]).filter((id): id is string => typeof id === 'string' && id.length > 0))]
    const oversightPending = Boolean(change.oversight?.requested && change.oversight.inputRef === change.currentInputRef && change.oversight.decision?.result !== 'accept')
    return [{
      id: change.id,
      title: change.title,
      cwd: change.cwd,
      priority: change.priority,
      revision: change.currentRevision,
      control: change.control,
      status: view.status,
      activeRuns: view.blockers.length,
      sessionIds,
      blockers: view.blockers,
      ...(oversightPending ? { needsHumanLook: true } : {}),
      ...(!oversightPending && view.humanAction?.action === 'accept' ? { readyToAccept: true } : {}),
    }]
  })
}

/** Project WorkBook changes for `IdleChecker` routine wake-ups. */
export function projectWorkIdle(book: WorkBook): WorkIdleItem[] {
  const allRuns = book.listRuns()
  return book.listChanges().flatMap(change => {
    const view = book.workView(change.id)
    if (!view) return []
    const runs = allRuns.filter(run => run.changeId === change.id)
    const sessionIds = [...new Set(runs.flatMap(run => [run.sessionId, run.requestedSessionId]).filter((id): id is string => typeof id === 'string' && id.length > 0))]
    const awaitingHumanOversight = Boolean(
      change.oversight?.requested
      && change.oversight.inputRef === change.currentInputRef
      && !change.oversight.decision,
    )
    const readyToAccept = Boolean(
      view.humanAction?.action === 'accept'
      && (!change.oversight?.requested || change.oversight.decision?.result === 'accept'),
    )
    return [{
      id: change.id,
      title: change.title,
      cwd: change.cwd,
      priority: change.priority,
      control: change.control,
      status: view.status,
      sessionIds,
      ...(awaitingHumanOversight ? { awaitingHumanOversight: true } : {}),
      ...(readyToAccept ? { readyToAccept: true } : {}),
    }]
  })
}
