/**
 * Explicit first-match stage tables for a Change, mirroring the ordered-rule
 * classification in superagent `src/core/stage.ts`: the first matching row wins.
 */
import { acceptPayload, lookRequest, type PendingGlance, type WorkBoardItem } from './work-board.ts'

export type WorkStatus = 'cancelled' | 'rework' | 'unverified' | 'done' | 'review' | 'settling' | 'running' | 'waiting'
export type WorkLane = 'ended' | 'person' | 'working'

export interface WorkStatusFacts {
  readonly cancelled: boolean
  readonly verdictBlock?: 'rework' | 'unverified'
  readonly closedOut: boolean
  readonly reviewOpen: boolean
  readonly settling: boolean
  readonly openRuns: boolean
}

interface StageRow<Facts, Stage> {
  readonly id: Stage
  readonly when: (facts: Facts) => boolean
}

export const WORK_STATUS_STAGES: readonly StageRow<WorkStatusFacts, WorkStatus>[] = [
  { id: 'cancelled', when: facts => facts.cancelled },
  { id: 'unverified', when: facts => facts.verdictBlock === 'unverified' },
  { id: 'rework', when: facts => facts.verdictBlock === 'rework' },
  { id: 'done', when: facts => facts.closedOut },
  { id: 'review', when: facts => facts.reviewOpen },
  { id: 'settling', when: facts => facts.settling },
  { id: 'running', when: facts => facts.openRuns },
  { id: 'waiting', when: () => true },
]

export function workStatus(facts: WorkStatusFacts): WorkStatus {
  for (const row of WORK_STATUS_STAGES) {
    if (row.when(facts)) return row.id
  }
  throw new Error('WORK_STATUS_STAGES has no unconditional fallback')
}

export interface WorkLaneFacts {
  readonly status: WorkStatus
  readonly awaitsAccept: boolean
  readonly awaitsLook: boolean
}

export const WORK_LANE_STAGES: readonly StageRow<WorkLaneFacts, WorkLane>[] = [
  { id: 'ended', when: facts => facts.status === 'done' || facts.status === 'cancelled' },
  { id: 'person', when: facts => facts.awaitsAccept || facts.awaitsLook },
  { id: 'working', when: () => true },
]

export function workLaneForFacts(facts: WorkLaneFacts): WorkLane {
  for (const row of WORK_LANE_STAGES) {
    if (row.when(facts)) return row.id
  }
  throw new Error('WORK_LANE_STAGES has no unconditional fallback')
}

export function workLane(item: WorkBoardItem, pending: readonly PendingGlance[]): WorkLane {
  const look = lookRequest(item, pending)
  return workLaneForFacts({
    status: item.status,
    awaitsAccept: acceptPayload(item) !== undefined,
    awaitsLook: typeof look === 'object' && look !== null,
  })
}
