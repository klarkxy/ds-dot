/** Typed host event subscriptions so index.ts does not repeat untyped ctx.on casts. */
import type { Context } from '@deepseek-ai/cordis'
import type { RawEvent } from './chat.ts'

interface HostEventMap<AgentLike> {
  readonly 'settings/document-updated': (ns: unknown) => void
  readonly 'tools/change': () => void
  readonly 'agent/created': (payload: { readonly agent?: AgentLike }) => void
  readonly 'workspace/session-archived': (request: { readonly sessionId?: string }) => void
  readonly 'api-session/removed': (sessionId: string) => void
  readonly 'session/event': (session: { readonly id?: string }, event: RawEvent) => void
  readonly 'agent/assistant-stream': (payload: {
    readonly agent?: AgentLike
    readonly frame?: { readonly type?: string; readonly chunk?: { readonly type?: string; readonly text?: string } }
  }) => void
}

/** Bind a typed event subscriber to a Cordis context for host events not in the base type map. */
export function bindHostEvents<AgentLike>(ctx: Context): <K extends keyof HostEventMap<AgentLike>>(
  name: K,
  listener: HostEventMap<AgentLike>[K],
) => () => void {
  const host = ctx as unknown as { on(event: string, fn: (...args: never[]) => void): () => void }
  return (name, listener) => host.on(name, listener as (...args: never[]) => void)
}
