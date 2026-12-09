/**
 * The evidence ledger of a change: a derived, append-only view over the work
 * book's existing records. Every entry is a stable pointer plus a short
 * deterministic label — never report content — so a later run can cite what
 * came before instead of copying it. Nothing here is persisted; the ledger is
 * rebuilt from the records on every read. No node:* imports: the same view may
 * render client-side.
 */
import type { ChangeRecord, InputRecord, RunRecord, VerificationRecord } from './work.ts'

/** @inferred no direct importer; declaration emit names it through EvidenceEntry's role field. */
export type EvidenceRole = 'requested' | 'worked' | 'fixed' | 'reviewed' | 'found' | 'verified' | 'unverified' | 'decided' | 'closed'

export interface EvidenceEntry {
  readonly at: number
  readonly pointer: string
  readonly role: EvidenceRole
  readonly actor: string
  readonly inputRef: string
  readonly inputRevision: number
  readonly cites: readonly string[]
  readonly label: string
  readonly report?: boolean
}

const RUN_ROLE: Readonly<Record<string, EvidenceRole>> = { work: 'worked', rework: 'fixed', review: 'reviewed' }
const VERDICT_ROLE: Readonly<Record<string, EvidenceRole>> = { accept: 'verified', rework: 'found', unverified: 'unverified' }
/** Sort rank when two entries share a timestamp: records happen in this order. */
const KIND_RANK: Readonly<Record<string, number>> = { input: 0, run: 1, verification: 2, decision: 3, closeout: 4 }

function kindOf(pointer: string): number {
  const kind = pointer.slice(0, pointer.indexOf(':'))
  return KIND_RANK[kind] ?? 9
}

function dedupe(pointers: readonly (string | undefined)[]): string[] {
  const out: string[] = []
  for (const pointer of pointers) if (pointer && !out.includes(pointer)) out.push(pointer)
  return out
}

export function evidenceLedger(input: {
  readonly change: ChangeRecord
  readonly inputs: readonly InputRecord[]
  readonly runs: readonly RunRecord[]
  readonly verifications: readonly VerificationRecord[]
  readonly hasReport?: (runId: string) => boolean
}): EvidenceEntry[] {
  const { change, inputs, runs, verifications } = input
  const entries: EvidenceEntry[] = []
  for (const row of inputs) {
    const superseded = row.supersedes ? inputs.find(item => item.id === row.supersedes) : undefined
    entries.push({
      at: row.createdAt,
      pointer: `input:${row.id}@${row.revision}`,
      role: 'requested',
      actor: row.source,
      inputRef: row.id,
      inputRevision: row.revision,
      cites: row.supersedes ? [`input:${row.supersedes}${superseded ? `@${superseded.revision}` : ''}`] : [],
      label: `revision ${row.revision}`,
    })
  }
  for (const run of runs) {
    entries.push({
      at: run.createdAt,
      pointer: `run:${run.id}`,
      role: RUN_ROLE[run.kind] ?? 'worked',
      actor: run.sessionId ? `session:${run.sessionId}` : `run:${run.id}`,
      inputRef: run.inputRef,
      inputRevision: run.inputRevision,
      cites: run.reworkOf ? [`run:${run.reworkOf}`] : [],
      label: `${run.kind} ${run.phase}`,
      report: input.hasReport?.(run.id) ?? false,
    })
  }
  for (const verification of verifications) {
    let pass = 0
    let fail = 0
    let unverified = 0
    for (const check of verification.checks) {
      if (check.verdict === 'pass') pass += 1
      else if (check.verdict === 'fail') fail += 1
      else if (check.verdict === 'unverified') unverified += 1
    }
    entries.push({
      at: verification.createdAt,
      pointer: `verification:${verification.id}`,
      role: VERDICT_ROLE[verification.verdict] ?? 'unverified',
      actor: 'dot',
      inputRef: verification.inputRef,
      inputRevision: verification.inputRevision,
      cites: dedupe([
        ...(verification.reviewRunId ? [`run:${verification.reviewRunId}`] : []),
        ...verification.runIds.map(runId => `run:${runId}`),
        ...verification.checks.flatMap(check => check.evidenceRefs),
      ]),
      label: `${pass} pass · ${fail} fail · ${unverified} unverified`,
    })
  }
  const decision = change.oversight?.decision
  if (change.oversight && decision) {
    entries.push({
      at: decision.at,
      pointer: `decision:${change.id}@${decision.at}`,
      role: 'decided',
      actor: 'user',
      inputRef: change.oversight.inputRef,
      inputRevision: change.oversight.inputRevision,
      cites: decision.verificationId ? [`verification:${decision.verificationId}`] : [],
      label: `user ${decision.result}`,
    })
  }
  const closeout = change.closeout
  if (closeout) {
    const ref = closeout.inputRef ?? change.currentInputRef
    const material = inputs.find(row => row.id === ref)
    entries.push({
      at: closeout.at ?? change.updatedAt,
      pointer: `closeout:${closeout.verificationId}`,
      role: 'closed',
      actor: 'dot',
      inputRef: ref,
      inputRevision: material?.revision ?? change.currentRevision,
      cites: [`verification:${closeout.verificationId}`],
      label: 'closed out',
    })
  }
  return entries.sort((left, right) =>
    left.at - right.at || kindOf(left.pointer) - kindOf(right.pointer) || (left.pointer < right.pointer ? -1 : left.pointer > right.pointer ? 1 : 0))
}

/** One line per entry, pointers and labels only — never any report body. */
export function formatEvidenceLedger(entries: readonly EvidenceEntry[]): string {
  return entries.map(entry => {
    const cites = entry.cites.length ? ` · cites: ${entry.cites.join(', ')}` : ''
    const report = entry.report ? ' · report captured' : ''
    return `${entry.pointer} · ${entry.role} · ${entry.actor} · ${entry.label}${cites}${report}`
  }).join('\n')
}
