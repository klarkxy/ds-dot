import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { jsonArray, samePathList } from './work-actions.ts'
import { WorkBook } from './work.ts'

it('matches dispatch paths to the reservation by physical identity and type', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dot-dispatch-alias-'))
  const target = join(root, 'target')
  const alias = join(root, 'alias')
  try {
    mkdirSync(target)
    mkdirSync(join(root, 'target-other'))
    symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const book = new WorkBook(async () => {})
    const change = await book.createChange({ title: 'Alias', cwd: root, goal: 'edit', at: 1 })
    const reserved = await book.reserveRun({
      changeId: change.id, root: { workspaceRoot: root },
      writeScope: { kind: 'paths', paths: [{ path: target, type: 'directory' }] }, at: 2,
    })
    if (!reserved.ok) throw new Error(reserved.message)
    expect(samePathList(reserved.run, [{ path: alias, type: 'directory' }])).toBe(true)
    expect(samePathList(reserved.run, [{ path: alias, type: 'file' }])).toBe(false)
    expect(samePathList(reserved.run, [{ path: 'target-other', type: 'directory' }])).toBe(false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

describe('jsonArray', () => {
  it('parses ordinary arrays and array values', () => {
    expect(jsonArray(['a'])).toEqual(['a'])
    expect(jsonArray('["a",2]')).toEqual(['a', 2])
    expect(jsonArray('')).toBeUndefined()
    expect(jsonArray('{"a":1}')).toBeUndefined()
  })

  it('repairs a complete array followed only by stray closing brackets', () => {
    expect(jsonArray('["one","two"]]}')).toEqual(['one', 'two'])
    expect(jsonArray(' ["brackets [ in string ]", {"x": [1]}] \n]}')).toEqual(['brackets [ in string ]', { x: [1] }])
  })

  it('still rejects trailing content and malformed arrays', () => {
    expect(jsonArray('["one"] trailing')).toBeUndefined()
    expect(jsonArray('["one"')).toBeUndefined()
    expect(jsonArray('not json')).toBeUndefined()
  })
})
