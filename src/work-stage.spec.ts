import { describe, expect, it } from 'vitest'
import {
  WORK_LANE_STAGES,
  WORK_STATUS_STAGES,
  workLane,
  workLaneForFacts,
  workStatus,
  type WorkLaneFacts,
  type WorkStatusFacts,
} from './work-stage.ts'
import type { WorkBoardItem } from './work-board.ts'

const facts = (patch: Partial<WorkStatusFacts> = {}): WorkStatusFacts => ({
  cancelled: false,
  closedOut: false,
  reviewOpen: false,
  settling: false,
  openRuns: false,
  ...patch,
})

const laneFacts = (patch: Partial<WorkLaneFacts> = {}): WorkLaneFacts => ({
  status: 'running',
  awaitsAccept: false,
  awaitsLook: false,
  ...patch,
})

const item = (patch: Partial<WorkBoardItem> = {}): WorkBoardItem => ({
  id: 'c-1', title: 'Ship', priority: 2, revision: 4, inputRef: 'in-4', control: 'open', status: 'running',
  runs: [], blockers: [],
  verification: { id: 'v-4', verdict: 'accept', subjectKey: 'subject-4', inputRef: 'in-4', inputRevision: 4 },
  humanAction: { action: 'accept', expectedInputRef: 'in-4', expectedInputRevision: 4, expectedVerificationId: 'v-4', expectedSubjectKey: 'subject-4' },
  ...patch,
})

const currentLook = {
  id: 'look-1', kind: 'approval', detail: JSON.stringify({ changeId: 'c-1', inputRevision: 4, verificationId: 'v-4', subjectKey: 'subject-4' }),
}

describe('WORK_STATUS_STAGES', () => {
  it('keeps the explicit first-match row order', () => {
    expect(WORK_STATUS_STAGES.map(row => row.id)).toEqual(['cancelled', 'unverified', 'rework', 'done', 'review', 'settling', 'running', 'waiting'])
  })

  it('matches every status row', () => {
    expect(workStatus(facts({ cancelled: true }))).toBe('cancelled')
    expect(workStatus(facts({ verdictBlock: 'unverified' }))).toBe('unverified')
    expect(workStatus(facts({ verdictBlock: 'rework' }))).toBe('rework')
    expect(workStatus(facts({ closedOut: true }))).toBe('done')
    expect(workStatus(facts({ reviewOpen: true }))).toBe('review')
    expect(workStatus(facts({ settling: true }))).toBe('settling')
    expect(workStatus(facts({ openRuns: true }))).toBe('running')
    expect(workStatus(facts())).toBe('waiting')
  })

  it('gives cancelled and a verdict block precedence over later rows', () => {
    expect(workStatus(facts({ cancelled: true, verdictBlock: 'rework', closedOut: true, reviewOpen: true, openRuns: true }))).toBe('cancelled')
    expect(workStatus(facts({ verdictBlock: 'unverified', closedOut: true, reviewOpen: true, openRuns: true }))).toBe('unverified')
  })

  it('orders review before settling and settling before running', () => {
    expect(workStatus(facts({ reviewOpen: true, settling: true, openRuns: true }))).toBe('review')
    expect(workStatus(facts({ settling: true, openRuns: true }))).toBe('settling')
  })
})

describe('WORK_LANE_STAGES', () => {
  it('keeps the explicit first-match row order', () => {
    expect(WORK_LANE_STAGES.map(row => row.id)).toEqual(['ended', 'person', 'working'])
  })

  it('matches every lane row', () => {
    expect(workLaneForFacts(laneFacts({ status: 'done' }))).toBe('ended')
    expect(workLaneForFacts(laneFacts({ status: 'cancelled' }))).toBe('ended')
    expect(workLaneForFacts(laneFacts({ awaitsAccept: true }))).toBe('person')
    expect(workLaneForFacts(laneFacts({ awaitsLook: true }))).toBe('person')
    expect(workLaneForFacts(laneFacts())).toBe('working')
  })

  it('lets ended beat person even when a done item still carries an accept action', () => {
    expect(workLaneForFacts(laneFacts({ status: 'done', awaitsAccept: true, awaitsLook: true }))).toBe('ended')
    expect(workLane(item({ status: 'done' }), [])).toBe('ended')
  })

  it('lets person beat working for rework and unverified statuses', () => {
    expect(workLaneForFacts(laneFacts({ status: 'rework', awaitsAccept: true }))).toBe('person')
    expect(workLaneForFacts(laneFacts({ status: 'unverified', awaitsLook: true }))).toBe('person')
  })

  it('derives awaitsAccept and awaitsLook from the board item and pending card', () => {
    expect(workLane(item(), [])).toBe('person')
    expect(workLane(item({ humanAction: undefined, oversight: { requested: true, inputRef: 'in-4', inputRevision: 4 } }), [currentLook])).toBe('person')
    expect(workLane(item({ humanAction: undefined, oversight: undefined }), [])).toBe('working')
  })
})
