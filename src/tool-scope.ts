/** Execution and visibility gating for a preset's agent scope.
 *
 * Visibility restrictions must be applied to the agent scope after the preset
 * mounts — never to the preset's own registration scope: ToolsService.view
 * treats every ancestor layer as inherited, so an `allow: []` registered on
 * the preset scope would also hide the preset's own tools from the agent
 * child scope that assembles the request, leaving the model with no tool
 * list at all (and falling back to raw text-call syntax).
 */
import type { Context } from '@deepseek-ai/cordis'
import { usesToolRegistry, type HostToolCatalog } from './dsh-compat.ts'
import { defineTool } from '@deepseek-ai/dsh-tools'

interface ToolScope {
  tools: HostToolCatalog & {
    restrict(filter: { allow: readonly string[] }): () => void
  }
  on(event: 'tools/pre-execute', listener: (exec: GateExec, next: () => Promise<{ kind: string }>) => Promise<{ kind: string }>): () => void
}

/** What a `tools/pre-execute` gate observes of the pending call. */
interface GateExec {
  readonly name: string
  readonly callId?: string
  readonly arguments?: unknown
  readonly signal?: AbortSignal
}

/** `next` lets the call run; anything else replaces the decision. */
export type GateVerdict = 'next' | { readonly kind: string; readonly reason?: string }

/**
 * Keep the pre-execute execution gate on the preset scope: ancestor-layer
 * listeners still observe the agent's executions, so a tool outside the allow
 * list that somehow reaches the model is denied at run time. Names outside the
 * locked set go to `decideExtra` when present — the dynamic verdict for the
 * extra-capability layer — and deny when it returns undefined or throws.
 */
export function gateToolExecution(ctx: Context, allowedNames: readonly string[], decideExtra?: (exec: GateExec) => Promise<GateVerdict>, guard?: (exec: GateExec) => string | undefined | Promise<string | undefined>): void {
  const host = ctx as unknown as ToolScope
  const allowed = new Set(allowedNames)
  ctx.effect(() => host.on('tools/pre-execute', async (exec, next) => {
    const denied = await guard?.(exec)
    if (denied !== undefined) return { kind: 'deny', reason: denied }
    if (allowed.has(exec.name)) return next()
    if (decideExtra !== undefined) {
      try {
        const verdict = await decideExtra({ name: exec.name, callId: exec.callId, arguments: exec.arguments, signal: exec.signal })
        if (verdict === 'next') {
          const denied = await guard?.(exec)
          if (denied !== undefined) return { kind: 'deny', reason: denied }
          return next()
        }
        if (verdict !== undefined) return verdict
      } catch { /* a failed check denies rather than leaks a call */ }
    }
    return { kind: 'deny', reason: 'This preset cannot run that tool.' }
  }))
}

/**
 * Restrict the agent scope to the allow list, keeping only names actually
 * visible there. Names the host never registered (an absent dsh-tool-web, a
 * missing dsh-dev-index) are omitted instead of throwing: `tools.restrict`
 * refuses unknown global names. An empty intersection, or a snapshot that
 * throws, still applies `allow: []`, which admits no inherited tool. Returning
 * without a restriction would leave every global tool visible.
 *
 * Use the Agent passed by the host to setup as the scope key. A linked plugin
 * can load a second copy of dsh-scope with a different private Symbol;
 * scopeOf(ctx) would then select the global view and omit the preset tools.
 */
export function restrictInheritedTools(agentCtx: unknown, allowedNames: readonly string[], scopeKey: object): () => void {
  const host = agentCtx as Context & ToolScope
  const tools = host.tools
  if (!tools || typeof tools.restrict !== 'function') return () => {}
  if (!scopeKey) {
    throw new TypeError('restrictInheritedTools needs the agent scope key: pass the Agent handed to the setup callback')
  }
  if (usesToolRegistry(tools)) {
    // In rc.1 getAll(agent) is only the selected root's directly callable
    // entries. Under PTC it says nothing about inherited program bindings.
    // Use the registry's own inherited-name validation. Keep an empty mask
    // installed while testing candidates; neither a probe nor a failure may
    // widen access, and the final restriction is applied before it is lifted.
    const closed = tools.restrict({ allow: [] })
    const allow: string[] = []
    try {
      for (const name of new Set(allowedNames)) {
        if (name === 'run_code') continue
        try {
          const release = tools.restrict({ allow: [name] })
          release()
          allow.push(name)
        } catch { /* absent or non-inherited names stay off */ }
      }
      const applied = tools.restrict({ allow })
      closed()
      return applied
    } catch {
      return closed
    }
  }
  let visible: ReadonlySet<string> | undefined
  try {
    visible = new Set(tools.schemas?.(scopeKey).map(tool => tool.name) ?? [])
  } catch { /* the empty allow below hides inherited tools */ }
  const allow = visible === undefined ? [] : allowedNames.filter(name => visible.has(name))
  return tools.restrict({ allow })
}

/** defineTool's input, kept opaque: its generic inference is too deep for these JSON schemas. */
export type ToolInput = Record<string, unknown>

/** Register a tool through defineTool and attach hostEffect after it (the standard host drops unknown options). */
export function registerDefinedTool(
  ctx: Context,
  tools: { register(definition: unknown): () => void },
  definition: ToolInput,
  readOnly = false,
): void {
  const made = (defineTool as unknown as (input: ToolInput) => Record<string, unknown>)(definition)
  ctx.effect(() => tools.register(readOnly ? { ...made, hostEffect: 'read-only' as const } : made))
}
