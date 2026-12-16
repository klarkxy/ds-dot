import { describe, expect, it } from 'vitest'
import {
  boxesFor, callsOverlap, colorLane, contiguousOverlap, estimateBoxes, forkPath, intervalOf,
  laneX, layoutRail, parallelGroups, railPaths, railWidth, rowAnchor, RUNNING_END, type RailCall,
} from './tool-rail.ts'

const call = (key: string, start: number | null, end: number | null): RailCall => ({ key, start, end })

describe('tool rail intervals', () => {
  it('treats a missing start as no interval and a running call as open to infinity', () => {
    expect(intervalOf(call('a', null, 10))).toBeNull()
    expect(intervalOf(call('a', Number.NaN, 10))).toBeNull()
    expect(intervalOf(call('a', 5, null))).toEqual([5, RUNNING_END])
    expect(intervalOf(call('a', 5, Number.POSITIVE_INFINITY))).toEqual([5, RUNNING_END])
    // An inverted end collapses to a point at the start.
    expect(intervalOf(call('a', 5, 2))).toEqual([5, 5])
    expect(intervalOf(call('a', 5, 9))).toEqual([5, 9])
  })

  it('overlaps half-open ranges while touching endpoints stay serial', () => {
    expect(callsOverlap(call('a', 0, 10), call('b', 5, 15))).toBe(true)
    expect(callsOverlap(call('a', 0, 10), call('b', 10, 15))).toBe(false)
    expect(callsOverlap(call('a', 0, 10), call('b', 10, null))).toBe(false)
    // A running call overlaps anything that starts after it.
    expect(callsOverlap(call('a', 0, null), call('b', 10, 15))).toBe(true)
    // A missing start never joins.
    expect(callsOverlap(call('a', null, 10), call('b', 0, 20))).toBe(false)
    // A collapsed point inside another call's range counts as overlapping it (upstream semantics);
    // two distinct points never overlap each other.
    expect(callsOverlap(call('a', 5, 5), call('b', 0, 20))).toBe(true)
    expect(callsOverlap(call('a', 5, 5), call('b', 10, 10))).toBe(false)
    expect(callsOverlap(call('a', 5, 5), call('b', 5, 5))).toBe(false)
  })

  it('groups overlap components of size two or more in input order', () => {
    const calls = [call('a', 0, 10), call('b', 5, 15), call('c', 20, 25), call('d', 8, 12)]
    const groups = parallelGroups(calls)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.map(member => member.key)).toEqual(['a', 'b', 'd'])
  })
})

describe('tool rail layout', () => {
  it('keeps serial calls on the trunk with no braid', () => {
    const layout = layoutRail([call('a', 0, 5), call('b', 5, 10), call('c', 10, 15)])
    expect(layout.rows.map(row => row.lane)).toEqual([0, 0, 0])
    expect(layout.batches).toHaveLength(0)
    expect(layout.laneCount).toBe(1)
  })

  it('forks overlapping calls to side lanes in row order', () => {
    const layout = layoutRail([call('a', 0, 10), call('b', 1, 11), call('c', 2, 12)])
    expect(layout.rows.map(row => [row.key, row.lane])).toEqual([['a', 1], ['b', 2], ['c', 3]])
    expect(layout.laneCount).toBe(4)
    expect(layout.batches).toHaveLength(1)
    const batch = layout.batches[0]!
    expect(batch.memberKeys).toEqual(['a', 'b', 'c'])
    expect(batch.landRow).toBe(0)
    expect(batch.joinRow).toBe(2)
  })

  it('keeps serial rows before and after a braid on the trunk', () => {
    const layout = layoutRail([
      call('s1', 0, 5),
      call('a', 10, 20), call('b', 11, 21),
      call('s2', 30, 35),
    ])
    expect(layout.rows.map(row => [row.key, row.lane])).toEqual([['s1', 0], ['a', 1], ['b', 2], ['s2', 0]])
    const batch = layout.batches[0]!
    expect(batch.forkRow).toBe(0)
    expect(batch.landRow).toBe(1)
    expect(batch.joinRow).toBe(2)
  })

  it('braids a still-running call with everything overlapping it', () => {
    const layout = layoutRail([call('a', 0, null), call('b', 1, 5), call('c', 6, 7)])
    expect(layout.rows.map(row => row.lane)).toEqual([1, 2, 3])
    expect(layout.batches).toHaveLength(1)
  })

  it('keeps a braid split by a non-member on the trunk', () => {
    // a and c overlap through time but x sits between them in row order without overlapping either.
    const layout = layoutRail([
      call('a', 0, 10),
      call('x', 20, 25),
      call('c', 5, 15),
    ])
    expect(layout.rows.map(row => [row.key, row.lane])).toEqual([['a', 0], ['x', 0], ['c', 0]])
    expect(layout.batches).toHaveLength(0)
  })

  it('contiguousOverlap falls back to the lone call across a gap', () => {
    const members = [call('a', 0, 10), call('x', 20, 25), call('c', 5, 15)]
    expect(contiguousOverlap(members, 'a').map(member => member.key)).toEqual(['a'])
    expect(contiguousOverlap(members, 'c').map(member => member.key)).toEqual(['c'])
    const contiguous = [call('a', 0, 10), call('b', 1, 11), call('c', 2, 12)]
    expect(contiguousOverlap(contiguous, 'b').map(member => member.key)).toEqual(['a', 'b', 'c'])
  })

  it('assigns fresh side lanes to a second disjoint braid', () => {
    const layout = layoutRail([
      call('a', 0, 10), call('b', 1, 11),
      call('c', 20, 30), call('d', 21, 31),
    ])
    expect(layout.batches).toHaveLength(2)
    expect(layout.rows.map(row => [row.key, row.lane])).toEqual([['a', 1], ['b', 2], ['c', 1], ['d', 2]])
    expect(layout.laneCount).toBe(3)
  })
})

describe('tool rail geometry', () => {
  it('spaces lanes and sizes the rail', () => {
    expect(laneX(0)).toBe(16)
    expect(laneX(1)).toBe(32)
    expect(colorLane(0)).toBe(0)
    expect(colorLane(1)).toBe(1)
    expect(colorLane(4)).toBe(1)
    expect(railWidth(1)).toBe(32)
    expect(railWidth(3)).toBe(64)
  })

  it('falls back to estimated boxes when measurement is missing or stale', () => {
    expect(boxesFor(2, undefined)).toEqual(estimateBoxes(2))
    expect(boxesFor(2, [{ top: 0, height: 10 }])).toEqual(estimateBoxes(2))
    const measured = [{ top: 0, height: 30, anchor: 10 }, { top: 30, height: 40, anchor: 12 }]
    expect(boxesFor(2, measured)).toEqual(measured)
    expect(rowAnchor(measured, 0)).toBe(10)
    expect(rowAnchor(measured, 1)).toBe(42)
  })

  it('draws fork, stem, and join curves for a braid and plain stems for serial rows', () => {
    const layout = layoutRail([
      call('s1', 0, 5),
      call('a', 10, 20), call('b', 11, 21),
      call('s2', 30, 35),
    ])
    const paths = railPaths(layout, estimateBoxes(4), new Set())
    const forks = paths.filter(path => path.role === 'fork')
    const joins = paths.filter(path => path.role === 'join')
    expect(forks).toHaveLength(2)
    expect(joins).toHaveLength(2)
    // Forks leave the trunk and land on their own lanes.
    expect(forks[0]!.d.startsWith(`M ${laneX(0)} `)).toBe(true)
    expect(forks[0]!.d.endsWith(` ${laneX(1)} ${forks[0]!.d.split(' ').pop()}`)).toBe(true)
    // Every curve is well-formed.
    for (const path of paths) expect(path.d).toMatch(/^M [\d.]+ [\d.]+ (C|V)/)
    // A serial-only layout draws no curves at all.
    const serial = layoutRail([call('a', 0, 5), call('b', 5, 10)])
    const serialPaths = railPaths(serial, estimateBoxes(2), new Set())
    expect(serialPaths.every(path => path.role === 'stem')).toBe(true)
    expect(serialPaths).toHaveLength(2)
  })

  it('keeps a running lane open instead of joining it back', () => {
    const layout = layoutRail([call('a', 0, null), call('b', 1, 5)])
    const paths = railPaths(layout, estimateBoxes(2), new Set(['a']))
    const laneA = paths.filter(path => path.lane === 1)
    expect(laneA.some(path => path.role === 'fork' && path.live)).toBe(true)
    expect(laneA.some(path => path.role === 'join')).toBe(false)
    // The finished member joins back.
    const laneB = paths.filter(path => path.lane === 2)
    expect(laneB.some(path => path.role === 'join')).toBe(true)
  })

  it('builds a shared-window fork path', () => {
    expect(forkPath(16, 32, 10, 30)).toBe('M 16 10 C 16 20 32 20 32 30')
  })
})
