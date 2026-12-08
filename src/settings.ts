/**
 * Host-side reading and patching of dot's settings. Stored rows read field by
 * field, so one bad value falls back to its default instead of losing the rest;
 * patches from the panel are checked strictly and refused as a whole.
 */
import { z } from 'zod'
import { isTaskOnlySelector } from './capabilities.ts'
import { DEFAULT_GITHUB_POLL_SETTINGS, DEFAULT_SETTINGS, GITHUB_ADMISSION_ACTIONS, GITHUB_EVENT_TYPES, GITHUB_POLL_DEFAULT_INTERVAL_SEC, GITHUB_POLL_DEFAULT_SOURCE_ID, GITHUB_POLL_MAX_INTERVAL_SEC, GITHUB_POLL_MIN_INTERVAL_SEC, GITHUB_SENDER_CLASSES, SETTING_FIELDS, TASK_MODEL_LIST_MAX, TASK_PRESET_OPTIONS, WATCHDOG_MODES, isMcpServerHeaders, isMcpServerUrl, MCP_NEW_SERVER_NAME_PATTERN, MCP_SERVER_NAME_PATTERN, mcpServerOf, type CapabilityGroupView, type DotMcpServer, type DotSettings, type WatchdogMode, type GithubPollSettings, type ModelChoice, type SettingField, type SettingLocks } from './contracts.ts'
import { type CopyLocale } from './i18n/index.ts'
import { CACHE_TTL_MAX_ENTRIES, CACHE_TTL_MAX_MINUTES } from './keepalive.ts'
import { isRecord } from './narrow.ts'
import { ADDRESS_MAX_CHARS, PERSONA_MAX_CHARS, defaultAddress, defaultPersona } from './persona.ts'

export const GITHUB_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*$/
export const SELF_MANAGED_FIELDS = ['scope', 'defaultTaskPreset', 'reflection', 'idleCheckMinutes'] as const satisfies readonly SettingField[]
export const SELF_SETTING_APPLIED = 'setting:self-applied'
export const SELF_SETTING_SUPERSEDED = 'setting:self-superseded'
const GITHUB_POLL_MAX_REPOS = 50
const GITHUB_POLL_MAX_ACTORS = 100
const GITHUB_POLL_MAX_ADMISSION_RULES = 200
const GITHUB_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/

export function normalizeGithubRepo(repo: string): string {
  return repo.trim().toLowerCase()
}

function normalizeGithubRepoList(repos: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of repos) {
    const norm = normalizeGithubRepo(raw)
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    out.push(norm)
  }
  return out
}

const githubAdmissionRuleSchema = z.object({
  repo: z.string().trim().min(1).max(200).transform(v => v === '*' ? '*' : normalizeGithubRepo(v)).refine(v => v === '*' || GITHUB_REPO_RE.test(v)),
  eventType: z.enum(GITHUB_EVENT_TYPES),
  senderClass: z.enum(GITHUB_SENDER_CLASSES),
  action: z.enum(GITHUB_ADMISSION_ACTIONS),
}).strict()

const githubRepoEntrySchema = z.string().trim().min(1).max(200).refine(v => GITHUB_REPO_RE.test(v)).transform(normalizeGithubRepo)

const githubPollSchema = z.object({
  enabled: z.boolean().default(false),
  repos: z.array(githubRepoEntrySchema).max(GITHUB_POLL_MAX_REPOS).default([]).transform(normalizeGithubRepoList),
  webhookRepos: z.array(githubRepoEntrySchema).max(GITHUB_POLL_MAX_REPOS).default([]).transform(normalizeGithubRepoList),
  ghPath: z.string().trim().min(1).max(500).default('gh'),
  hostname: z.string().trim().max(253).optional().transform(v => {
    const norm = v?.trim().toLowerCase()
    return norm && norm !== 'github.com' ? norm : undefined
  }).refine(v => v === undefined || GITHUB_HOST_RE.test(v)),
  intervalSec: z.number().int().min(GITHUB_POLL_MIN_INTERVAL_SEC).max(GITHUB_POLL_MAX_INTERVAL_SEC).default(GITHUB_POLL_DEFAULT_INTERVAL_SEC),
  streams: z.object({
    issues: z.boolean().default(true),
    pulls: z.boolean().default(true),
    comments: z.boolean().default(true),
    ci: z.boolean().default(true),
  }).strict().default({ issues: true, pulls: true, comments: true, ci: true }),
  ignoredActors: z.array(z.string().trim().min(1).max(100)).max(GITHUB_POLL_MAX_ACTORS).default([]).transform(list => [...new Set(list.map(v => v.trim().toLowerCase()))]),
  sourceId: z.string().trim().min(1).max(120).optional().transform(v => v || GITHUB_POLL_DEFAULT_SOURCE_ID),
  admission: z.array(githubAdmissionRuleSchema).max(GITHUB_POLL_MAX_ADMISSION_RULES).optional().default([]),
}).strict().refine(value => {
  const webhookSet = new Set(value.webhookRepos)
  return !value.repos.some(repo => webhookSet.has(repo))
}, { message: 'a repository cannot be enabled for both GitHub polling and webhook simultaneously' })

export function effectiveGithubPollSettings(settings?: Pick<DotSettings, 'githubPoll'>): GithubPollSettings {
  const raw = settings?.githubPoll
  if (!raw) return DEFAULT_GITHUB_POLL_SETTINGS
  return {
    ...DEFAULT_GITHUB_POLL_SETTINGS,
    ...raw,
    repos: normalizeGithubRepoList(raw.repos ?? []),
    webhookRepos: normalizeGithubRepoList(raw.webhookRepos ?? []),
    streams: {
      issues: raw.streams?.issues ?? true,
      pulls: raw.streams?.pulls ?? true,
      comments: raw.streams?.comments ?? true,
      ci: raw.streams?.ci ?? true,
    },
    ignoredActors: raw.ignoredActors ?? [],
    sourceId: raw.sourceId || GITHUB_POLL_DEFAULT_SOURCE_ID,
    admission: raw.admission ?? [],
  }
}

/** One stored `mcpServers` row; patches parse the record as a whole, stored reads drop bad rows. */
const MCP_SERVER_ROW = z.object({
  catalog: z.string().trim().min(1).max(100).optional(),
  url: z.string().trim().min(1).max(2000).refine(isMcpServerUrl),
  headers: z.record(z.string(), z.string().max(2000)).refine(isMcpServerHeaders).optional(),
  enabled: z.boolean(),
}).strict()

const WATCHDOG_MODE_SCHEMA: z.ZodType<WatchdogMode> = z.enum(WATCHDOG_MODES)

const FIELDS = {
  model: z.object({
    provider: z.string().trim().min(1).max(200),
    model: z.string().trim().min(1).max(200),
    reasoningEffort: z.string().trim().min(1).max(40).optional(),
  }).strict(),
  approvals: z.enum(['dot', 'human', 'deny']),
  questions: z.enum(['dot', 'human', 'off']),
  scope: z.enum(['all', 'tracked']),
  taskModels: z.object({
    mode: z.enum(['all', 'allow', 'deny']),
    list: z.array(z.string().trim().min(1).max(400)).max(TASK_MODEL_LIST_MAX),
  }).strict(),
  taskPermission: z.enum(['workspace-write', 'danger-full-access', 'safe-auto', 'auto']),
  defaultTaskPreset: z.enum(TASK_PRESET_OPTIONS),
  reflection: z.boolean(),
  autoUpdate: z.boolean(),
  idleCheckMinutes: z.number().int().min(0).max(1440),
  watchdogMode: WATCHDOG_MODE_SCHEMA,
  watchdogModel: z.union([
    z.string().trim().max(400).refine(v => v === '' || parseWatchdogModelChoice(v) !== undefined),
    z.object({
      provider: z.string().trim().min(1).max(200),
      model: z.string().trim().min(1).max(200),
      reasoningEffort: z.string().trim().min(1).max(40).optional(),
    }).strict(),
  ]).transform(v => typeof v === 'string' ? v : `${v.provider}/${v.model}`),
  cacheTtl: z.record(z.string().trim().min(1).max(400), z.number().int().min(0).max(CACHE_TTL_MAX_MINUTES))
    .refine(map => Object.keys(map).length <= CACHE_TTL_MAX_ENTRIES),
  persona: z.string().max(PERSONA_MAX_CHARS),
  address: z.string().trim().min(1).max(ADDRESS_MAX_CHARS),
  capabilities: z.object({
    grants: z.record(z.string().trim().min(1).max(400), z.enum(['off', 'ask', 'auto']))
      .refine(map => Object.keys(map).length <= CAPABILITY_GRANTS_MAX),
  }).strict(),
  mcpServers: z.record(
    z.string().regex(MCP_SERVER_NAME_PATTERN),
    MCP_SERVER_ROW,
  ).refine(map => Object.keys(map).length <= MCP_SERVERS_MAX),
  githubPoll: githubPollSchema,
  locks: z.object(Object.fromEntries(SETTING_FIELDS.map(field => [field, z.boolean().optional()]))).strict() satisfies z.ZodType<SettingLocks>,
} as const satisfies { readonly [K in keyof DotSettings]-?: z.ZodType<NonNullable<DotSettings[K]>> }

/** Parse a canonical `provider/model` string into a ModelChoice, or undefined if empty/malformed. */
export function parseWatchdogModelChoice(value: string | undefined): ModelChoice | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 400) return undefined
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash >= trimmed.length - 1) return undefined
  const provider = trimmed.slice(0, slash).trim()
  const model = trimmed.slice(slash + 1).trim()
  if (!provider || !model || provider.length > 200 || model.length > 200) return undefined
  return { provider, model }
}

/** Selector rows the capabilities field may hold at once. */
export const CAPABILITY_GRANTS_MAX = 500

/** Dot-local MCP servers the settings field may hold at once. */
const MCP_SERVERS_MAX = 100

/** Settings a patch may clear with null, going back to their defaults. */
const CLEARABLE = new Set<string>(['model', 'persona', 'address', 'mcpServers', 'githubPoll'])

type Field = keyof typeof FIELDS

class SettingsError extends Error {
  constructor(message: string) { super(message); this.name = 'SettingsError' }
}

export const TASK_PERMISSIONS = new Set<string>(['workspace-write', 'danger-full-access', 'safe-auto', 'auto'])

/** Stored `default` (follow host) from before that option was dropped. */
export function migrateTaskPermissionBaseline(value: unknown): unknown {
  return value === 'default' ? 'workspace-write' : value
}

/**
 * The stored settings; read field by field. A value that is not one of the
 * known presets leaves the default in place; a stored 'default' from before
 * the option was dropped migrates to 'workspace-write'.
 */
type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type ClearableField = 'model' | 'persona' | 'address' | 'mcpServers' | 'githubPoll'

function isField(key: string): key is Field {
  return Object.prototype.hasOwnProperty.call(FIELDS, key)
}

function isClearableField(key: Field): key is ClearableField {
  return CLEARABLE.has(key)
}

function assignParsedField<K extends Field>(target: Mutable<DotSettings>, key: K, raw: unknown, skipEmptyWatchdog = false): boolean {
  const parsed = FIELDS[key].safeParse(raw)
  if (!parsed.success) return false
  if (skipEmptyWatchdog && key === 'watchdogModel' && parsed.data === '') return false
  target[key] = parsed.data as DotSettings[K]
  return true
}

export function parseSettings(value: unknown): DotSettings {
  const row = isRecord(value) ? value : {}
  const out: Mutable<DotSettings> = { ...DEFAULT_SETTINGS }
  for (const key of Object.keys(FIELDS) as Field[]) {
    if (!(key in row)) continue
    if (key === 'locks' && isRecord(row.locks)) {
      const locks: Mutable<SettingLocks> = {}
      for (const field of SETTING_FIELDS) {
        if (typeof row.locks[field] === 'boolean') locks[field] = row.locks[field]
      }
      out.locks = locks
      continue
    }
    if (key === 'mcpServers' && isRecord(row.mcpServers)) {
      const servers: Record<string, DotMcpServer> = {}
      for (const [name, entry] of Object.entries(row.mcpServers)) {
        if (!MCP_SERVER_NAME_PATTERN.test(name)) continue
        const parsed = MCP_SERVER_ROW.safeParse(entry)
        if (parsed.success) servers[name] = parsed.data
      }
      if (Object.keys(servers).length > 0) out.mcpServers = servers
      continue
    }
    assignParsedField(out, key, row[key], true)
  }
  const permission = row.taskPermission
  if (permission === 'default') out.taskPermission = 'workspace-write'
  else if (typeof permission === 'string' && TASK_PERMISSIONS.has(permission)) {
    const parsed = FIELDS.taskPermission.safeParse(permission)
    if (parsed.success) out.taskPermission = parsed.data
  }
  return out
}

/** Apply a patch from the settings view; null on model, persona or address goes back to the default. */
export function patchSettings(current: DotSettings, patch: unknown, locale: CopyLocale = 'zh', groups?: readonly CapabilityGroupView[]): DotSettings {
  if (!isRecord(patch)) throw new SettingsError('settings patch must be an object')
  const defaults = { persona: defaultPersona(locale), address: defaultAddress(locale) }
  const next: Mutable<DotSettings> = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    // Retired with the run watchdog (#107): full-object client saves may still
    // carry these stored fields, but patch writes must not change them.
    if (key === 'watchdogMode' || key === 'watchdogModel') continue
    if (!isField(key)) throw new SettingsError(`unknown setting: ${key}`)
    if (isClearableField(key) && value === null) {
      delete next[key]
      continue
    }
    if (key === 'locks') {
      const parsed = FIELDS.locks.safeParse(value)
      if (!parsed.success) throw new SettingsError(`invalid value for ${key}`)
      const locks: Mutable<SettingLocks> = { ...parsed.data }
      delete locks.watchdogMode
      delete locks.watchdogModel
      if (typeof current.locks?.watchdogMode === 'boolean') locks.watchdogMode = current.locks.watchdogMode
      if (typeof current.locks?.watchdogModel === 'boolean') locks.watchdogModel = current.locks.watchdogModel
      next.locks = locks
      continue
    }
    if (key === 'mcpServers') {
      const parsed = FIELDS.mcpServers.safeParse(value)
      if (!parsed.success) throw new SettingsError(`invalid value for ${key}`)
      // A stored legacy name still passes through on unrelated saves, but a
      // key absent in current settings is an addition and must be strict.
      for (const name of Object.keys(parsed.data)) {
        if (!(name in (current.mcpServers ?? {})) && !MCP_NEW_SERVER_NAME_PATTERN.test(name)) {
          throw new SettingsError(`invalid value for ${key}`)
        }
      }
      next.mcpServers = parsed.data
      continue
    }
    // Task-run tools (and all-task-only groups) are never granted to dot; a
    // grant row on one is a dead write. A patch carrying a stored row
    // unchanged is a carry-along, not a new grant, and deleting the row stays
    // allowed.
    if (key === 'capabilities') {
      const parsed = FIELDS.capabilities.safeParse(value)
      if (!parsed.success) throw new SettingsError(`invalid value for ${key}`)
      const stored = current.capabilities?.grants ?? {}
      for (const [sel, grant] of Object.entries(parsed.data.grants)) {
        if (isTaskOnlySelector(sel, groups) && stored[sel] !== grant) {
          const name = sel.startsWith('tool:') ? sel.slice(5) : sel
          throw new SettingsError(`${name} belongs to task runs and cannot be granted to Dorothy; remove the selector instead`)
        }
      }
      next.capabilities = parsed.data
      continue
    }
    if (key === 'persona' || key === 'address') {
      const parsed = FIELDS[key].safeParse(value)
      if (!parsed.success) throw new SettingsError(`invalid value for ${key}`)
      if (parsed.data.trim() === defaults[key].trim()) { delete next[key]; continue }
      next[key] = parsed.data
      continue
    }
    if (!assignParsedField(next, key, value)) throw new SettingsError(`invalid value for ${key}`)
  }
  // A newly added server never inherits grants a human gave to something
  // else: drop its `mcp:` selector and every `tool:` selector that resolves
  // to it under longest-prefix attribution over the resulting server set.
  const added = Object.keys(next.mcpServers ?? {}).filter(name => !(name in (current.mcpServers ?? {})))
  return withoutMcpGrants(next, added)
}

export function withoutMcpGrants(settings: DotSettings, servers: readonly string[]): DotSettings {
  if (servers.length === 0) return settings
  const names = Object.keys(settings.mcpServers ?? {})
  const selectors = Object.entries(settings.capabilities?.grants ?? {})
  const retained = selectors.filter(([selector]) => {
    if (selector.startsWith('mcp:')) return !servers.includes(selector.slice(4))
    const owner = selector.startsWith('tool:') ? mcpServerOf(selector.slice(5), names) : undefined
    return owner === undefined || !servers.includes(owner)
  })
  return retained.length === selectors.length ? settings : { ...settings, capabilities: { grants: Object.fromEntries(retained) } }
}

/** Dorothy can only change unlocked fields; proposals cannot change locks. */
export function lockedField(current: DotSettings, field: string): SettingField | undefined {
  if (!SETTING_FIELDS.some(key => key === field)) throw new SettingsError(`unknown setting: ${field}`)
  const key = field as SettingField
  if (current.locks?.[key] === true) throw new SettingsError(`${field} is locked by the human`)
  return key
}
