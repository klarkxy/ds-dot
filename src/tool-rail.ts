/**
 * Git-trajectory rail for one tool activity group in dot's chat. Adapted from
 * @klarkxy/dsh-tool-graph v0.1.0 (SATA-2.1, see NOTICE.md): the overlap model
 * and rail geometry are ported, the nesting/subagent/placement machinery is
 * dropped because dot's calls are flat — no call ever parents another.
 *
 * Calls whose half-open [start, end) ranges overlap are one parallel braid.
 * A running call is open to +∞. A missing start never joins a braid. Touching
 * endpoints stay serial. Serial calls sit on the trunk lane 0; every member of
 * a braid forks to its own side lane at the first member's row and joins back
 * at the last member's row.
 */

export const RUNNING_END = Number.POSITIVE_INFINITY

export interface RailCall {
  readonly key: string
  readonly start: number | null
  readonly end: number | null
}

/** Known start required. Running calls stay open. An inverted end collapses to a point. */
export function intervalOf(call: RailCall): readonly [number, number] | null {
  if (call.start === null || !Number.isFinite(call.start)) return null
  if (call.end === null) return [call.start, RUNNING_END]
  if (!Number.isFinite(call.end)) return [call.start, RUNNING_END]
  return [call.start, Math.max(call.end, call.start)]
}

/** Overlapping half-open ranges. Touching endpoints (one call ends at the instant the next starts) stay serial. */
export function callsOverlap(left: RailCall, right: RailCall): boolean {
  const a = intervalOf(left)
  const b = intervalOf(right)
  if (!a || !b) return false
  return a[0] < b[1] && b[0] < a[1]
}

function components(calls: readonly RailCall[]): RailCall[][] {
  const parent = calls.map((_, index) => index)
  const find = (index: number): number => {
    let root = index
    while (parent[root] !== root) root = parent[root]!
    let cursor = index
    while (parent[cursor] !== root) {
      const next = parent[cursor]!
      parent[cursor] = root
      cursor = next
    }
    return root
  }
  const union = (left: number, right: number) => {
    const a = find(left)
    const b = find(right)
    if (a !== b) parent[b] = a
  }
  for (let i = 0; i < calls.length; i++) {
    for (let j = i + 1; j < calls.length; j++) {
      if (callsOverlap(calls[i]!, calls[j]!)) union(i, j)
    }
  }
  const groups = new Map<number, RailCall[]>()
  const order: number[] = []
  for (let i = 0; i < calls.length; i++) {
    const root = find(i)
    let group = groups.get(root)
    if (!group) {
      group = []
      groups.set(root, group)
      order.push(root)
    }
    group.push(calls[i]!)
  }
  return order.map(root => groups.get(root)!)
}

/** Overlap components of size 2 or more, members in input order. */
export function parallelGroups(calls: readonly RailCall[]): RailCall[][] {
  return components(calls).filter(group => group.length >= 2)
}

/**
 * The overlap component that contains `key`, or just that call when a
 * non-member sits between members: the rail cannot braid across a gap.
 */
export function contiguousOverlap(membersInOrder: readonly RailCall[], key: string): readonly RailCall[] {
  const self = membersInOrder.find(member => member.key === key)
  if (!self) return []
  const keys = new Set(components(membersInOrder).find(group => group.some(member => member.key === key))?.map(member => member.key))
  let seen = false
  let gap = false
  for (const member of membersInOrder) {
    if (keys.has(member.key)) {
      if (gap) return [self]
      seen = true
    } else if (seen) {
      gap = true
    }
  }
  return seen ? membersInOrder.filter(member => keys.has(member.key)) : [self]
}

export interface RailRow {
  readonly key: string
  readonly lane: number
  readonly batchId: string | null
}

export interface RailBatch {
  readonly id: string
  readonly lanes: readonly number[]
  readonly memberKeys: readonly string[]
  /** Row the fork curves leave (the row above the braid, or the first member when it is the top). */
  readonly forkRow: number
  /** Row of the first member, where every fork curve of this braid lands. */
  readonly landRow: number
  /** Last row of the braid. */
  readonly joinRow: number
}

export interface RailLayout {
  readonly rows: readonly RailRow[]
  readonly batches: readonly RailBatch[]
  readonly laneCount: number
}

/**
 * Lay out one flat run of consecutive calls. Serial rows stay on the trunk;
 * a contiguous overlap component of two or more fans out to side lanes
 * 1..N in row order.
 */
export function layoutRail(calls: readonly RailCall[]): RailLayout {
  const rows: RailRow[] = []
  const batches: RailBatch[] = []
  let maxLane = 0
  const consumed = new Set<string>()
  calls.forEach((call, index) => {
    if (consumed.has(call.key)) return
    const side = contiguousOverlap(calls, call.key)
    if (side.length >= 2) {
      const startRow = index
      const lanes: number[] = []
      for (const member of side) {
        consumed.add(member.key)
        const lane = lanes.length + 1
        lanes.push(lane)
        maxLane = Math.max(maxLane, lane)
      }
      const joinRow = startRow + side.length - 1
      const id = `b:${side[0]!.key}`
      batches.push({
        id,
        lanes,
        memberKeys: side.map(member => member.key),
        forkRow: startRow > 0 ? startRow - 1 : 0,
        landRow: startRow,
        joinRow,
      })
      // Emit rows for the whole braid now; the forEach skips them later.
      side.forEach((member, memberIndex) => {
        rows[startRow + memberIndex] = { key: member.key, lane: lanes[memberIndex]!, batchId: id }
      })
      return
    }
    consumed.add(call.key)
    rows[index] = { key: call.key, lane: 0, batchId: null }
  })
  return { rows, batches, laneCount: rows.length === 0 ? 1 : maxLane + 1 }
}

// ---- geometry --------------------------------------------------------------

export const LANE_WIDTH = 16
export const RAIL_PAD = 8
export const ROW_HEIGHT = 28
export const FORK_DROP = 12

export interface RowBox {
  readonly top: number
  readonly height: number
  /** Distance from the row top to the node. An expanded detail keeps the node on the title. */
  readonly anchor?: number
}

export interface RailPath {
  readonly d: string
  readonly lane: number
  readonly role: 'stem' | 'fork' | 'join'
  readonly live: boolean
}

export function laneX(lane: number): number {
  return RAIL_PAD + lane * LANE_WIDTH + LANE_WIDTH / 2
}

/** Trunk plus three branch colors, reused after the third side lane. */
export function colorLane(lane: number): number {
  if (lane <= 0) return 0
  return ((lane - 1) % 3) + 1
}

export function railWidth(laneCount: number): number {
  return RAIL_PAD * 2 + Math.max(laneCount, 1) * LANE_WIDTH
}

export function estimateBoxes(rowCount: number): RowBox[] {
  return Array.from({ length: rowCount }, (_, index) => ({
    top: index * ROW_HEIGHT,
    height: ROW_HEIGHT,
    anchor: ROW_HEIGHT / 2,
  }))
}

export function boxesFor(rowCount: number, measured: readonly RowBox[] | undefined): RowBox[] {
  if (measured && measured.length === rowCount && measured.every(box => box.height > 0)) return [...measured]
  return estimateBoxes(rowCount)
}

function round(value: number): string {
  return (Math.round(value * 100) / 100).toString()
}

/** Shared-window curve: both controls stack on the endpoint x values, so a higher lane stays right of a lower one. */
export function forkPath(x0: number, x1: number, y0: number, y1: number): string {
  const mid = (y0 + y1) / 2
  return `M ${round(x0)} ${round(y0)} C ${round(x0)} ${round(mid)} ${round(x1)} ${round(mid)} ${round(x1)} ${round(y1)}`
}

/** Node center. Uses the title anchor when a row is taller than its button. */
export function rowAnchor(boxes: readonly RowBox[], index: number): number {
  const box = boxes[index] ?? { top: index * ROW_HEIGHT, height: ROW_HEIGHT, anchor: ROW_HEIGHT / 2 }
  return box.top + (box.anchor ?? box.height / 2)
}

function bottom(boxes: readonly RowBox[], index: number): number {
  const box = boxes[index] ?? { top: index * ROW_HEIGHT, height: ROW_HEIGHT }
  return box.top + box.height
}

/** Row indexes whose side-lane stem is drawn by the batch, not by the row box. */
function batchSideRows(layout: RailLayout): Set<number> {
  const covered = new Set<number>()
  for (const batch of layout.batches) {
    for (let index = batch.landRow; index <= batch.joinRow; index++) covered.add(index)
  }
  return covered
}

/**
 * Stems, shared-window forks, and joins for one flat tool activity group.
 * A side lane runs from the shared landing height through every member to the
 * join; a member that is still running keeps its lane open instead of curving
 * back.
 */
export function railPaths(layout: RailLayout, boxes: readonly RowBox[], running: ReadonlySet<string>): RailPath[] {
  const paths: RailPath[] = []
  const covered = batchSideRows(layout)
  const batchRows = new Map<string, number>()
  layout.rows.forEach((row, index) => batchRows.set(row.key, index))
  const stem = (lane: number, y0: number, y1: number, live: boolean) => {
    if (y1 <= y0) return
    paths.push({
      d: `M ${round(laneX(lane))} ${round(y0)} V ${round(y1)}`,
      lane,
      role: 'stem',
      live,
    })
  }
  for (let index = 0; index < layout.rows.length; index++) {
    if (covered.has(index)) continue
    const row = layout.rows[index]!
    const box = boxes[index] ?? { top: index * ROW_HEIGHT, height: ROW_HEIGHT }
    stem(row.lane, box.top, box.top + box.height, running.has(row.key))
  }
  for (const batch of layout.batches) {
    const forkRow = layout.rows[batch.forkRow]
    // The previous row is another side branch, not the trunk. Fork from where
    // that branch rejoined the trunk, or the two curves cross.
    const forkY = forkRow && forkRow.lane !== 0
      ? bottom(boxes, batch.forkRow)
      : rowAnchor(boxes, batch.forkRow)
    const landY = Math.max(rowAnchor(boxes, batch.landRow), forkY)
    const joinY = rowAnchor(boxes, batch.joinRow)
    const joinEnd = Math.max(bottom(boxes, batch.joinRow), joinY)
    // The trunk passes through the braid so the rail continues above and below.
    const from = bottom(boxes, batch.forkRow)
    if (joinEnd > from) stem(0, from, joinEnd, false)
    const seen = new Set<number>()
    batch.lanes.forEach((lane, laneIndex) => {
      if (seen.has(lane)) return
      seen.add(lane)
      const memberKey = batch.memberKeys[laneIndex]
      const live = memberKey !== undefined && running.has(memberKey)
      const endY = live ? joinEnd : joinY
      paths.push({
        d: forkPath(laneX(0), laneX(lane), forkY, landY),
        lane,
        role: 'fork',
        live,
      })
      if (endY > landY) stem(lane, landY, endY, live)
      if (!live) {
        paths.push({
          d: forkPath(laneX(lane), laneX(0), joinY, joinEnd),
          lane,
          role: 'join',
          live: false,
        })
      }
    })
  }
  return paths
}
