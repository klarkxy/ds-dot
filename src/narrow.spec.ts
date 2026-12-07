import { describe, expect, it } from 'vitest'
import { asRecord, finiteNum, isRecord, nonNegativeNum, strOrEmpty, messageOf } from './narrow.ts'

describe('narrow helpers', () => {
  it('identifies plain objects and rejects null, primitives, and arrays', () => {
    const obj = { a: 1 }
    expect(isRecord(obj)).toBe(true)
    expect(asRecord(obj)).toBe(obj)
    for (const bad of [null, undefined, 0, 'x', true, [], [1]]) {
      expect(isRecord(bad)).toBe(false)
      expect(asRecord(bad)).toBeUndefined()
    }
  })

  it('distinguishes finiteNum and nonNegativeNum', () => {
    expect(finiteNum(0)).toBe(0)
    expect(finiteNum(-5)).toBe(-5)
    expect(finiteNum(Number.NaN)).toBeUndefined()
    expect(finiteNum(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(finiteNum('1')).toBeUndefined()

    expect(nonNegativeNum(0)).toBe(0)
    expect(nonNegativeNum(42)).toBe(42)
    expect(nonNegativeNum(-1)).toBeUndefined()
    expect(nonNegativeNum(Number.NaN)).toBeUndefined()
  })

  it('narrows strings with empty-string fallback', () => {
    expect(strOrEmpty('ok')).toBe('ok')
    expect(strOrEmpty(123)).toBe('')
    expect(strOrEmpty(null)).toBe('')
  })

  it('extracts error messages consistently', () => {
    expect(messageOf(new Error('boom'))).toBe('boom')
    expect(messageOf('plain failure')).toBe('plain failure')
    expect(messageOf(null)).toBe('unknown error')
    expect(messageOf({ message: 'ignored' })).toBe('unknown error')
  })
})
