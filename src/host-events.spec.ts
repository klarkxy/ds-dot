import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { bindHostEvents } from './host-events.ts'

describe('bindHostEvents', () => {
  it('forwards typed subscriptions to ctx.on and returns the disposer', () => {
    const dispose = vi.fn()
    const calls: Array<{ event: string; fn: (...args: unknown[]) => void }> = []
    const ctx = {
      on(event: string, fn: (...args: unknown[]) => void) {
        calls.push({ event, fn })
        return dispose
      },
    } as unknown as Context

    const onHost = bindHostEvents<{ readonly id?: string }>(ctx)
    const seen: unknown[] = []
    const stop = onHost('workspace/session-archived', request => seen.push(request.sessionId))

    expect(calls).toHaveLength(1)
    expect(calls[0]!.event).toBe('workspace/session-archived')
    calls[0]!.fn({ sessionId: 's-42' })
    expect(seen).toEqual(['s-42'])
    stop()
    expect(dispose).toHaveBeenCalledTimes(1)
  })
})
