import { describe, expect, it } from 'vitest'
import { evidenceLedger, formatEvidenceLedger, type EvidenceEntry } from './evidence-ledger.ts'
import type { ChangeRecord, InputRecord, RunRecord, VerificationRecord } from './work.ts'

function inputRow(patch: Partial<InputRecord> = {}): InputRecord {
  return {
    id: 'in-1', changeId: 'c-1', revision: 1, goal: 'g', requirements: [], steps: [],
    source: 'user', createdAt: 100, ...patch,
  } as InputRecord
}

function runRow(patch: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1', changeId: 'c-1', kind: 'work', inputRevision: 1, inputRef: 'in-1',
    phase: 'completed', createdAt: 200, ...patch,
  } as RunRecord
}

function verificationRow(patch: Partial<VerificationRecord> = {}): VerificationRecord {
  return {
    id: 'v-1', changeId: 'c-1', inputRevision: 1, inputRef: 'in-1', runIds: [],
    checks: [], verdict: 'accept', createdAt: 300, ...patch,
  } as VerificationRecord
}

function changeRow(patch: Partial<ChangeRecord> = {}): ChangeRecord {
  return {
    id: 'c-1', currentInputRef: 'in-1', currentRevision: 1, updatedAt: 900, createdAt: 100, ...patch,
  } as ChangeRecord
}

function ledgerOf(input: Parameters<typeof evidenceLedger>[0]): EvidenceEntry[] {
  return evidenceLedger(input)
}

describe('evidenceLedger', () => {
  it('maps each record kind to its pointer, role, actor and label', () => {
    const entries = ledgerOf({
      change: changeRow(),
      inputs: [inputRow()],
      runs: [
        runRow({ id: 'run-1', kind: 'work', sessionId: 's-1' }),
        runRow({ id: 'run-2', kind: 'rework', reworkOf: 'run-1', createdAt: 210 }),
        runRow({ id: 'run-3', kind: 'review', createdAt: 220, sessionId: undefined }),
      ],
      verifications: [],
    })
    const byPointer = new Map(entries.map(entry => [entry.pointer, entry]))
    const requested = byPointer.get('input:in-1@1')
    expect(requested?.role).toBe('requested')
    expect(requested?.actor).toBe('user')
    expect(requested?.label).toBe('revision 1')
    const worked = byPointer.get('run:run-1')
    expect(worked?.role).toBe('worked')
    expect(worked?.actor).toBe('session:s-1')
    expect(worked?.label).toBe('work completed')
    const fixed = byPointer.get('run:run-2')
    expect(fixed?.role).toBe('fixed')
    expect(fixed?.cites).toEqual(['run:run-1'])
    const reviewed = byPointer.get('run:run-3')
    expect(reviewed?.role).toBe('reviewed')
    expect(reviewed?.actor).toBe('run:run-3')
  })

  it('cites the superseded input with its revision when known, bare when not', () => {
    const entries = ledgerOf({
      change: changeRow(),
      inputs: [
        inputRow({ id: 'in-1', revision: 1, createdAt: 100 }),
        inputRow({ id: 'in-2', revision: 2, createdAt: 150, supersedes: 'in-1' }),
        inputRow({ id: 'in-3', revision: 3, createdAt: 160, supersedes: 'in-gone' }),
      ],
      runs: [],
      verifications: [],
    })
    expect(entries.find(e => e.pointer === 'input:in-2@2')?.cites).toEqual(['input:in-1@1'])
    expect(entries.find(e => e.pointer === 'input:in-3@3')?.cites).toEqual(['input:in-gone'])
  })

  it('dedupes verification cites in order: reviewRunId, runIds, then check evidenceRefs', () => {
    const entries = ledgerOf({
      change: changeRow(),
      inputs: [],
      runs: [],
      verifications: [verificationRow({
        reviewRunId: 'run-9',
        runIds: ['run-1', 'run-9', 'run-2'],
        checks: [
          { requirementRef: 'R1', applicability: 'applicable', verdict: 'pass', evidenceRefs: ['run:run-1', 'run:run-1#R1.a', 'file:out.txt'] },
          { requirementRef: 'R2', applicability: 'applicable', verdict: 'fail', evidenceRefs: ['run:run-1#R1.a'] },
          { requirementRef: 'R3', applicability: 'not-applicable', verdict: 'not-applicable', evidenceRefs: [] },
        ],
      })],
    })
    const entry = entries[0]
    expect(entry.role).toBe('verified')
    expect(entry.actor).toBe('dot')
    expect(entry.cites).toEqual(['run:run-9', 'run:run-1', 'run:run-2', 'run:run-1#R1.a', 'file:out.txt'])
    expect(entry.label).toBe('1 pass · 1 fail · 0 unverified')
  })

  it('maps verification verdicts to found/unverified roles', () => {
    const entries = ledgerOf({
      change: changeRow(),
      inputs: [],
      runs: [],
      verifications: [
        verificationRow({ id: 'v-1', verdict: 'rework', createdAt: 300 }),
        verificationRow({ id: 'v-2', verdict: 'unverified', createdAt: 310 }),
      ],
    })
    expect(entries.find(e => e.pointer === 'verification:v-1')?.role).toBe('found')
    expect(entries.find(e => e.pointer === 'verification:v-2')?.role).toBe('unverified')
  })

  it('emits decision and closeout entries with oversight-derived input refs', () => {
    const entries = ledgerOf({
      change: changeRow({
        oversight: { requested: true, inputRef: 'in-1', inputRevision: 2, decision: { result: 'accept', verificationId: 'v-1', source: 'user', at: 800 } },
        closeout: { verificationId: 'v-1', source: 'dot', at: 850 },
      }),
      inputs: [inputRow({ id: 'in-1', revision: 2 })],
      runs: [],
      verifications: [],
    })
    const decision = entries.find(e => e.role === 'decided')
    expect(decision?.pointer).toBe('decision:c-1@800')
    expect(decision?.actor).toBe('user')
    expect(decision?.cites).toEqual(['verification:v-1'])
    expect(decision?.label).toBe('user accept')
    expect(decision?.inputRevision).toBe(2)
    const closed = entries.find(e => e.role === 'closed')
    expect(closed?.pointer).toBe('closeout:v-1')
    expect(closed?.cites).toEqual(['verification:v-1'])
    expect(closed?.inputRef).toBe('in-1')
    expect(closed?.inputRevision).toBe(2)
  })

  it('sorts by at, then kind rank, then pointer', () => {
    const entries = ledgerOf({
      change: changeRow(),
      inputs: [inputRow({ id: 'in-1', createdAt: 100 })],
      runs: [
        runRow({ id: 'run-2', createdAt: 100 }),
        runRow({ id: 'run-1', createdAt: 100 }),
      ],
      verifications: [verificationRow({ createdAt: 100 })],
    })
    expect(entries.map(e => e.pointer)).toEqual(['input:in-1@1', 'run:run-1', 'run:run-2', 'verification:v-1'])
  })

  it('is append-only: a later record only appends entries', () => {
    const base = {
      change: changeRow(),
      inputs: [inputRow()],
      runs: [runRow({ id: 'run-1', createdAt: 200 })],
      verifications: [] as VerificationRecord[],
    }
    const before = ledgerOf(base)
    const after = ledgerOf({ ...base, verifications: [verificationRow({ createdAt: 400 })] })
    expect(after.length).toBe(before.length + 1)
    expect(after.slice(0, before.length)).toEqual(before)
  })

  it('labels and lines carry pointers only, never report content', () => {
    const entries = ledgerOf({
      change: changeRow(),
      inputs: [],
      runs: [runRow({ id: 'run-1' })],
      verifications: [],
      hasReport: id => id === 'run-1',
    })
    expect(entries[0].report).toBe(true)
    const text = formatEvidenceLedger(entries)
    expect(text).toContain('run:run-1')
    expect(text).toContain('report captured')
    expect(text).not.toContain('PASS')
    for (const entry of entries) {
      expect(entry.label.length).toBeLessThan(60)
    }
  })

  it('format renders one line per entry with cites', () => {
    const text = formatEvidenceLedger(ledgerOf({
      change: changeRow(),
      inputs: [inputRow()],
      runs: [runRow({ id: 'run-2', kind: 'rework', reworkOf: 'run-1', createdAt: 200 })],
      verifications: [],
    }))
    const lines = text.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('cites: run:run-1')
  })
})
