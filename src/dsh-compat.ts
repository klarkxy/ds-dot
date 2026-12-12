/** Narrow structural adapters shared by the rc.5 executor and rc.1 registries. */
export interface HostToolEntry {
  readonly name: string
  readonly description?: string
}

export interface HostToolCatalog {
  definitions?(scope?: unknown): readonly HostToolEntry[]
  schemas?(scope?: unknown): readonly HostToolEntry[]
  getAll?(scope?: unknown): readonly HostToolEntry[]
  setRoot?: unknown
}

export function usesToolRegistry(tools: { setRoot?: unknown; getAll?: unknown; schemas?: unknown } | undefined): boolean {
  return typeof tools?.setRoot === 'function' || (typeof tools?.getAll === 'function' && typeof tools.schemas !== 'function')
}

/**
 * The selected rc.1 root only exposes direct model entries. A PTC root
 * returning run_code is not an inventory of its bindings; never expose it as
 * an ordinary grant or infer binding permissions from it.
 */
export function hostToolEntries(tools: HostToolCatalog | undefined, scope?: unknown, legacy: 'definitions' | 'schemas' = 'definitions'): readonly HostToolEntry[] {
  if (tools === undefined) return []
  try {
    const read = usesToolRegistry(tools) ? tools.getAll : tools[legacy]
    return (read?.call(tools, scope) ?? []).filter(tool => tool.name !== 'run_code')
  } catch {
    return []
  }
}

type PresetRow = { readonly id: string; readonly name: string }

/** Keep Dot's custom tool grants native even if the profile default uses PTC. */
export function dotNativeToolRoot(tools: HostToolCatalog | undefined): readonly PresetRow[] {
  return usesToolRegistry(tools) ? [{ id: 'tool-registry-native', name: '@deepseek-ai/dsh-tool-registry-native' }] : []
}

export function dotDocumentTool(tools: HostToolCatalog | undefined): PresetRow {
  return usesToolRegistry(tools)
    ? { id: 'tool-document', name: '@deepseek-ai/dsh-tool-document' }
    : { id: 'tool-office', name: '@deepseek-ai/dsh-tool-office' }
}

/** The first pair retains the prior read/convert allowance; recalculation remains opt-in. */
export const DOCUMENT_READ_TOOLS = ['office_render', 'office_convert', 'document_render', 'document_convert'] as const
export const DOCUMENT_GUARDED_TOOLS = [...DOCUMENT_READ_TOOLS, 'office_recalculate', 'document_recalculate'] as const

/** Prefer the RC model endpoint. Never retry an actual RC authorization/network failure on legacy. */
export function modelCatalogReader<T>(modern?: { catalog?: () => Promise<T> }, legacy?: { modelCatalog?: () => Promise<T> }): (() => Promise<T>) | undefined {
  if (typeof modern?.catalog === 'function') return modern.catalog.bind(modern)
  if (typeof legacy?.modelCatalog === 'function') return legacy.modelCatalog.bind(legacy)
  return undefined
}
