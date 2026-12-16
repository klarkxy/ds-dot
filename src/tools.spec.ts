import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAssistantMessage, ToolCallId, type Message } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import { SHOW_VIEW_MIXED_SUMMARY, showViewSharesStep } from './card-step.ts'
import { apply, TASK_ACTIONS } from './tools.ts'
import { OUTSIDE_READ_REFUSAL } from './read-guard.ts'
import { localReadShell, READ_SHELL_TOOL } from './read-shell.ts'
import { ArenaQueryError } from './arena-models.ts'
import { DotError } from './dot-error.ts'
import { formatTaskModels } from './task-models.ts'
import { apply as applyReflection, REFLECTION_COGNITION_TOOL, REFLECTION_PROPOSE_TOOL, REFLECTION_SUBMIT_TOOL } from './reflection.ts'
import { DEFAULT_SETTINGS, TOOL, type DotSettings } from './contracts.ts'
import { DEFAULT_PERSONA } from './persona.ts'
import { agreementEntriesFromText, cognitionEntriesFromText } from './memory.ts'
import { settingsUpdateBlock, SelfSettings } from './self-settings.ts'
import { DotStore } from './store.ts'

interface Seg { sessionId: string; persona: string; opening?: string; agreements?: string; cognition?: string }

const catalog = {
  fallback: { provider: 'openai', model: 'gpt-6.2-sol' },
  models: [
    { provider: 'anthropic', model: 'claude-fable-5-2', name: 'Claude Fable 5.2' },
    { provider: 'openai', model: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
    { provider: 'p', model: 'extra-1', name: 'Extra 1' },
    { provider: 'p', model: 'extra-2', name: 'Extra 2' },
    { provider: 'p', model: 'extra-3', name: 'Extra 3' },
    { provider: 'p', model: 'extra-4', name: 'Extra 4' },
  ],
}

/** An id allocator standing in for the persisted counter. */
const ids = (prefix: 'a' | 'c') => { let n = 0; return () => `${prefix}${++n}` }

const guardHome = mkdtempSync(join(tmpdir(), 'dsh-dot-tools-home-'))
const attachmentRoot = mkdtempSync(join(tmpdir(), 'dsh-dot-tools-attachments-'))
const officeRoot = mkdtempSync(join(tmpdir(), 'dsh-dot-tools-office-'))
const guardRoots: string[] = [guardHome, attachmentRoot, officeRoot]

/** Load the preset row against a recording host: every definition must compile. */
function load(settings: { current: DotSettings; segment?: Seg; notes?: string; cognition?: string } = { current: DEFAULT_SETTINGS }) {
  const registered: Array<Record<string, unknown>> = []
  const listeners: Record<string, Array<(exec: { name: string; arguments?: unknown }, next: () => Promise<{ kind: string }>) => Promise<{ kind: string; reason?: string }>>> = {}
  const sections: Array<{ name: string; order: number; text: (context?: { agent?: { session?: { id?: string } } }) => string }> = []
  const store = new DotStore(undefined)
  const view = async () => ({
    agreements: { entries: agreementEntriesFromText(settings.notes ?? '', [], 0, ids('a')), canUndo: false },
    cognition: { entries: cognitionEntriesFromText(settings.cognition ?? '', [], 0, ids('c')).map(entry => ({ ...entry, active: true })), history: [] },
  })
  // A real SelfSettings backed by a real DotStore so the locks guard works.
  const service = {
    store,
    knowledgeView: view,
    setAgreements: view,
    editAgreements: view,
    editCognition: view,
    undoAgreements: view,
    restoreCognition: view,
    settingsChanged: async () => {},
    serialSettings: async <T>(work: () => Promise<T>) => work(),
  }
  const realSelf = new SelfSettings(service as never)
  let cardNumber = 0
  const ctx = {
    tools: {
      schemas: () => [],
      restrict: () => () => {},
      register(definition: Record<string, unknown>) { registered.push(definition); return () => {} },
    },
    on(event: string, listener: never) { (listeners[event] ??= []).push(listener); return () => {} },
    systemPrompt: { section(section: (typeof sections)[number]) { sections.push(section); return () => {} } },
    dot: {
      store: { get settings() { return settings.current }, get segment() { return settings.segment } },
      host: {
        listModels: async () => catalog,
      },
      listModels: async (query?: { mode?: 'recommend' | 'raw'; tags?: string; limit?: number }) => {
        try {
          return formatTaskModels(settings.current.taskModels, catalog, query ?? {})
        } catch (error) {
          if (error instanceof ArenaQueryError) throw new DotError('dot/invalid-model-query', error.message)
          throw error
        }
      },
      currentAgreementsBlock: () => settings.notes ?? '',
      currentCognitionBlock: () => settings.cognition ?? '',
      readGithub: async (args: string, signal?: AbortSignal) => JSON.stringify({ args, hasSignal: signal instanceof AbortSignal }),
      manageRecipe: async (args: Record<string, unknown>) => JSON.stringify(args),
      homeDir: guardHome,
      readRoots: () => guardRoots,
      capabilityGate: async () => undefined,
      cognitionList: async (input?: { query?: string; offset?: number; limit?: number }) => JSON.stringify(input ?? {}),
      selfSettings: realSelf,
      answer: (id: string, answer: unknown) => JSON.stringify({ id, answer }),
      presentCard: async (shown: { title: string; view: Record<string, unknown>; interactive: boolean }, callId?: string) => {
        cardNumber += 1
        return {
          owner: 'dsh-deep-view', title: shown.title, view: shown.view, interactive: shown.interactive,
          awaitReply: shown.interactive, ...(callId ? { viewId: callId } : {}),
          ...(shown.interactive ? { dotCard: { number: cardNumber } } : {}),
        }
      },
    },
    effect(fn: () => unknown) { fn() },
  }
  apply(ctx as never)
  return Object.assign(registered, { sections, listeners })
}

/** The private preset gets the same schema guard as the public dot tools. */
function loadReflection() {
  const registered: Array<Record<string, unknown>> = []
  applyReflection({
    tools: {
      schemas: () => [],
      restrict: () => () => {},
      register(definition: Record<string, unknown>) { registered.push(definition); return () => {} },
    },
    dot: {},
    on: () => () => {},
    effect(fn: () => unknown) { fn() },
  } as never)
  return registered
}

const allSchemas = () => [...load(), ...loadReflection()]
const inspectionTools = localReadShell.availability().available ? [READ_SHELL_TOOL] : []

describe('dot tools', () => {
  it('keeps the private reflection preset to read-only lookups and one restricted submission', () => {
    expect(loadReflection().map(tool => tool.name).sort()).toEqual([TOOL.searchHistory, TOOL.readHistory, REFLECTION_COGNITION_TOOL, REFLECTION_SUBMIT_TOOL, REFLECTION_PROPOSE_TOOL].sort())
  })
  it('compiles every dot tool definition through defineTool and keeps the scoped search tools', () => {
    const names = load().map(tool => tool.name)
    expect([...names].sort()).toEqual([...Object.values(TOOL), 'show_view', 'glob', 'grep', ...inspectionTools].sort())
    expect(names).toHaveLength(23 + inspectionTools.length)
    expect(new Set(names).size).toBe(23 + inspectionTools.length)
  })

  it('denies credential-like paths, symlinks, bare credential dirs, and malformed arguments on inherited exact-path file tools', async () => {
    const gate = load().listeners['tools/pre-execute']?.[0]
    expect(gate).toBeTypeOf('function')
    const next = async () => ({ kind: 'next' })
    await expect(gate!({ name: 'read', arguments: { file_path: '/home/u/.ssh/id_rsa' } }, next)).resolves.toMatchObject({ kind: 'deny', reason: expect.stringMatching(/credential/) })
    await expect(gate!({ name: 'read_image', arguments: { file_path: '/home/u/.ssh/id_rsa' } }, next)).resolves.toMatchObject({ kind: 'deny' })
    await expect(gate!({ name: 'office_render', arguments: { input: '/tmp/deck.pptx', output_dir: '/Users/alice/.aws' } }, next)).resolves.toMatchObject({ kind: 'deny' })
    await expect(gate!({ name: 'office_convert', arguments: JSON.stringify({ input: '/tmp/.aws/credentials' }) }, next)).resolves.toMatchObject({ kind: 'deny' })
    // Fail-closed when arguments are malformed, missing, array-shaped, or smuggle non-string path fields.
    await expect(gate!({ name: 'read', arguments: '{malformed json' }, next)).resolves.toMatchObject({ kind: 'deny' })
    await expect(gate!({ name: 'read', arguments: undefined }, next)).resolves.toMatchObject({ kind: 'deny' })
    await expect(gate!({ name: 'read', arguments: ['not-an-object'] }, next)).resolves.toMatchObject({ kind: 'deny' })
    await expect(gate!({ name: 'read', arguments: { file_path: { nested: '/home/u/.ssh/id_rsa' } } }, next)).resolves.toMatchObject({ kind: 'deny' })

    // Workspace symlinks/junctions escaping to .ssh or .env are resolved and denied.
    const sandbox = mkdtempSync(join(tmpdir(), 'dsh-dot-guard-'))
    guardRoots.push(sandbox)
    try {
      const ws = join(sandbox, 'workspace')
      const sshDir = join(sandbox, '.ssh')
      mkdirSync(ws)
      mkdirSync(sshDir)
      writeFileSync(join(sshDir, 'id_rsa'), 'PRIVATE')
      writeFileSync(join(ws, '.env.example'), 'KEY=')
      symlinkSync(sshDir, join(ws, 'ssh-link'), 'junction')
      await expect(gate!({ name: 'read', arguments: { file_path: join(ws, 'ssh-link', 'id_rsa') } }, next)).resolves.toMatchObject({ kind: 'deny' })
      let fileLinksSupported = false
      try {
        symlinkSync(join(sshDir, 'id_rsa'), join(ws, 'leak.txt'))
        symlinkSync('/nonexistent/home/.ssh/id_rsa', join(ws, 'dangling-leak.txt'))
        fileLinksSupported = true
      } catch { /* Windows without symlink privilege */ }
      if (fileLinksSupported) {
        await expect(gate!({ name: 'read', arguments: { file_path: join(ws, 'leak.txt') } }, next)).resolves.toMatchObject({ kind: 'deny' })
        await expect(gate!({ name: 'read', arguments: { file_path: join(ws, 'dangling-leak.txt') } }, next)).resolves.toMatchObject({ kind: 'deny' })
      }
      await expect(gate!({ name: 'read', arguments: { file_path: join(ws, '.env.example') } }, next)).resolves.toEqual({ kind: 'next' })
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
    await expect(gate!({ name: 'read', arguments: { file_path: join(guardHome, 'notes.md') } }, next)).resolves.toEqual({ kind: 'next' })
    await expect(gate!({ name: 'read_image', arguments: { file_path: join(guardHome, 'photo.png') } }, next)).resolves.toEqual({ kind: 'next' })
    await expect(gate!({ name: 'read', arguments: { file_path: join(attachmentRoot, 'ab', 'abcdef', 'notes.md') } }, next)).resolves.toEqual({ kind: 'next' })
    const outsideRead = gate!({ name: 'read', arguments: { file_path: join(tmpdir(), 'dsh-dot-outside-readable-roots.txt') } }, next)
    await expect(outsideRead).resolves.toMatchObject({ kind: 'deny', reason: expect.stringMatching(/outside/) })
    await expect(gate!({ name: 'office_render', arguments: { input: join(guardHome, 'deck.pptx'), output_dir: join(officeRoot, 'rendered') } }, next)).resolves.toEqual({ kind: 'next' })
    await expect(gate!({ name: 'office_convert', arguments: { input: join(guardHome, 'report.docx'), output: join(officeRoot, 'report.txt') } }, next)).resolves.toEqual({ kind: 'next' })
    const outsideOffice = gate!({ name: 'office_render', arguments: { input: join(tmpdir(), 'dsh-dot-outside-office-input.pptx') } }, next)
    await expect(outsideOffice).resolves.toMatchObject({ kind: 'deny', reason: expect.stringMatching(/outside/) })
  })

  it('resolves relative reads against Dorothy home instead of the process cwd', async () => {
    const gate = load().listeners['tools/pre-execute']?.[0]
    const next = async () => ({ kind: 'next' })
    expect(guardHome).not.toBe(process.cwd())
    expect(guardRoots).not.toContain(process.cwd())
    await expect(gate!({ name: 'read', arguments: { file_path: 'notes.md' } }, next)).resolves.toEqual({ kind: 'next' })
    const outside = gate!({ name: 'read', arguments: { file_path: '../outside.txt' } }, next)
    await expect(outside).resolves.toMatchObject({ kind: 'deny', reason: OUTSIDE_READ_REFUSAL })
  })

  it('keeps host-compatible search parameters on the scoped read-only tools', () => {
    const tools = load()
    for (const name of ['glob', 'grep']) {
      const tool = tools.find(row => row.name === name)!
      expect(tool.hostEffect).toBe('read-only')
      expect(Object.keys((tool.parameters as { properties: object }).properties)).toEqual(
        name === 'glob' ? ['pattern', 'path'] : ['pattern', 'path', 'include'],
      )
    }
  })

  it('classifies read-only tools and actions as concurrency-safe and keeps mutations exclusive', () => {
    const tools = load()
    const safety = (name: string) => {
      const tool = tools.find(row => row.name === name)!
      expect(tool.isConcurrencySafe, name).toBeTypeOf('function')
      return tool.isConcurrencySafe as (args: unknown) => boolean
    }
    // Always safe: pure host reads with no action dimension. defineTool validates
    // args before the classifier runs, so pass schema-valid arguments here.
    const alwaysValid: Array<[string, unknown]> = [
      ['glob', { pattern: '*.ts' }],
      ['grep', { pattern: 'x' }],
      [TOOL.github, { args: '["api","repos/a/b"]' }],
      [TOOL.overview, {}],
      [TOOL.read, { session_id: 's1' }],
      [TOOL.listModels, {}],
      [TOOL.searchHistory, { query: 'x' }],
      [TOOL.readHistory, { session_id: 's1' }],
      ...inspectionTools.map(name => [name, { argv: '["ls"]' }] as [string, unknown]),
    ]
    for (const [name, args] of alwaysValid) {
      expect(safety(name)(args), name).toBe(true)
      // Invalid arguments fail closed through schema validation.
      expect(safety(name)(undefined), `${name} undefined`).toBe(false)
    }
    // Actioned reads: exactly the pure read actions share a step.
    const readActions: Array<[string, readonly string[], readonly string[]]> = [
      [TOOL.workspace, ['list', 'inspect', 'files', 'read'], ['create']],
      [TOOL.task, ['read', 'list', 'presets', 'evidence'], TASK_ACTIONS.filter(action => !['read', 'list', 'presets', 'evidence'].includes(action))],
      [TOOL.answerPending, ['read'], ['settle']],
      [TOOL.schedule, ['list'], ['add', 'remove']],
      [TOOL.cognition, ['list'], ['add', 'update', 'remove']],
      [TOOL.settings, ['get', 'read'], ['propose']],
      [TOOL.recipe, ['list', 'read'], ['save', 'revise', 'restore', 'remove', 'decide', 'import_starters']],
      [TOOL.capabilities, ['list'], ['propose', 'propose_install']],
    ]
    for (const [name, safe, exclusive] of readActions) {
      const base = name === TOOL.answerPending ? { id: 'req-1' } : {}
      for (const action of safe) expect(safety(name)({ ...base, action }), `${name} action=${action}`).toBe(true)
      for (const action of exclusive) expect(safety(name)({ ...base, action }), `${name} action=${action}`).toBe(false)
      // Missing or odd actions fail closed.
      expect(safety(name)({}), `${name} missing action`).toBe(false)
      expect(safety(name)({ action: 42 }), `${name} odd action`).toBe(false)
      expect(safety(name)(undefined), `${name} missing args`).toBe(false)
      expect(safety(name)('not json'), `${name} malformed args`).toBe(false)
    }
    // Mutating or turn-shaping tools stay exclusive.
    for (const name of ['show_view', TOOL.sendToSession, TOOL.interruptSession, TOOL.archiveSession, TOOL.watchSession, TOOL.agreement, TOOL.newSegment]) {
      expect(safety(name)({}), name).toBe(false)
      expect(safety(name)({ action: 'list' }), name).toBe(false)
    }
  })

  it('matches widened credential names and symlinked exact paths without blocking safe files', async () => {
    const gate = load().listeners['tools/pre-execute']?.[0]
    const next = async () => ({ kind: 'next' })
    for (const filePath of ['/workspace/app.prod.env', 'docker.local.env', '/tmp/my key.key', 'cert (1).pem', '私钥.key']) {
      await expect(gate!({ name: 'read', arguments: { file_path: filePath } }, next)).resolves.toMatchObject({ kind: 'deny' })
    }

    const sandbox = mkdtempSync(join(tmpdir(), 'dsh-dot-exact-link-'))
    try {
      const sshDir = join(sandbox, '.ssh')
      const otherRepo = join(sandbox, 'other-repo')
      mkdirSync(sshDir)
      mkdirSync(otherRepo)
      symlinkSync(sshDir, join(otherRepo, 'ssh-link'), 'junction')
      await expect(gate!({ name: 'read', arguments: { file_path: join(otherRepo, 'ssh-link', 'id_rsa') } }, next)).resolves.toMatchObject({ kind: 'deny' })
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }

    for (const filePath of ['.env.example', 'app.env.example', 'id_rsa.pub']) {
      await expect(gate!({ name: 'read', arguments: { file_path: join(guardHome, filePath) } }, next)).resolves.toEqual({ kind: 'next' })
    }
  })

  it('marks only the reading tools read-only', () => {
    const readOnly = load().filter(tool => tool.hostEffect === 'read-only').map(tool => tool.name).sort()
    // dot_schedule is NOT read-only: add and remove mutate state.
    // dot_settings is NOT read-only: propose mutates state.
    // dot_workspace is NOT read-only: create mutates state.
    // dot_agreement / dot_cognition are NOT read-only: they mutate knowledge.
    // show_view is read-only so the no-approval dot policy runs it directly.
    expect(readOnly).toEqual([TOOL.github, TOOL.listModels, TOOL.overview, TOOL.read, TOOL.readHistory, TOOL.searchHistory, 'show_view', 'glob', 'grep', ...inspectionTools].sort())
  })

  it('registers the merged tools, not the old split ones', () => {
    const names = load().map(tool => tool.name)
    expect(names).toContain(TOOL.workspace)
    expect(names).toContain(TOOL.schedule)
    expect(names).toContain(TOOL.settings)
    expect(names).toContain(TOOL.agreement)
    expect(names).toContain(TOOL.cognition)
    for (const old of ['dot_list_workspaces', 'dot_create_workspace', 'dot_schedule_add', 'dot_schedule_list', 'dot_schedule_remove', 'dot_read_settings', 'dot_propose_settings', 'dot_remember', 'dot_forget']) {
      expect(names).not.toContain(old)
    }
  })

  it('exposes Arena recommendation tags and a raw compatibility mode', () => {
    type Tool = { description: string; parameters: { properties: Record<string, { description?: string; enum?: string[] }> } }
    const models = load().find(row => row.name === TOOL.listModels) as Tool
    expect(models.parameters.properties.mode?.enum).toEqual(['recommend', 'raw'])
    expect(models.parameters.properties.tags?.description).toContain('coding,review')
    expect(models.description).toContain('never selects a model or changes a route')
    expect(models.description).toContain('never replace a model the human named')
  })

  it('executes recommendations without a dispatch and preserves raw discovery and query errors', async () => {
    type Tool = { execute(args: unknown): Promise<string> }
    const models = load().find(row => row.name === TOOL.listModels) as Tool
    const recommended = await models.execute({ tags: 'coding', limit: 1 })
    expect(recommended).toContain('Recommendation only')
    expect(recommended).toContain('anthropic/claude-fable-5-2')
    expect(recommended).not.toContain('p/extra-4')
    const raw = await models.execute({ mode: 'raw' })
    expect(raw).toContain('runs on openai/gpt-6.2-sol, the default')
    expect(raw).toContain('- anthropic/claude-fable-5-2')
    expect(raw).toContain('- p/extra-4')
    expect(raw).not.toContain('Recommendation only')
    await expect(models.execute({ tags: 'telepathy' })).rejects.toMatchObject({ code: 'dot/invalid-model-query' })
  })

  it('lists inspect/files on workspaces and names the Deep View rich nodes', () => {
    const workspace = load().find(row => row.name === TOOL.workspace) as { parameters: { properties?: { action?: { enum?: string[] } }; action?: { enum?: string[] } }; description: string }
    const action = workspace.parameters.properties?.action ?? workspace.parameters.action
    expect(action?.enum).toEqual(['list', 'inspect', 'files', 'create', 'read'])
    expect(workspace.description).toContain('inspect')
    expect(workspace.description).toContain('files')
    expect(workspace.description).toContain('read')
    const view = load().find(row => row.name === 'show_view') as { description: string }
    for (const node of ['steps', 'math', 'flow', 'map', 'tabs', 'image', 'input', 'submit']) expect(view.description).toContain(node)
    expect(view.description).not.toContain('explore')
  })

  it('exposes import_starters and the starter parameter on dot_recipe and forwards them verbatim', async () => {
    const tool = load().find(row => row.name === TOOL.recipe) as {
      parameters: { properties: { action: { enum: string[] }; starter: Record<string, unknown> } }
      execute(args: unknown): Promise<string>
    }
    expect(tool.parameters.properties.action.enum).toEqual(['list', 'read', 'save', 'revise', 'restore', 'remove', 'decide', 'import_starters'])
    expect(tool.parameters.properties.starter).toMatchObject({ type: 'string' })
    expect(tool.parameters.properties.starter).not.toHaveProperty('enum')
    expect(JSON.parse(await tool.execute({ action: 'import_starters', dir: '/abs', starter: 'review' }))).toEqual({ action: 'import_starters', dir: '/abs', starter: 'review' })
    const withoutStarter = JSON.parse(await tool.execute({ action: 'import_starters', dir: '/abs' })) as Record<string, unknown>
    expect(withoutStarter).toEqual({ action: 'import_starters', dir: '/abs' })
    expect(withoutStarter).not.toHaveProperty('starter')
  })

  it('does not tell the model a review is read-only or that closeout takes a settled review', () => {
    type Tool = { description: string; parameters: { properties: Record<string, { description?: string }> } }
    const task = load().find(row => row.name === TOOL.task) as Tool
    const role = task.parameters.properties.role?.description ?? ''
    // Review holds the workspace exclusively so writers cannot run alongside, but the session launches read-only.
    expect(role).toContain('reserves the whole workspace')
    expect(role).toContain('read-only')
    expect(role).not.toContain('write access')
    // closeoutFromTool refuses a review that is already completed, failed, or stopped, then holds an open one.
    const review = task.parameters.properties.review_run_id?.description ?? ''
    expect(review).toContain('open review')
    expect(review).toContain('already completed, failed, or stopped')
    expect(review).not.toMatch(/settled/)
    // human_review gates acceptance. The first closeout records the verification and opens the decision.
    const human = task.parameters.properties.human_review?.description ?? ''
    expect(human).toContain('before acceptance')
    expect(human).not.toContain('before closeout')
  })

  it('no tool parameter schema uses oneOf / anyOf / allOf / const or a union type', () => {
    const tools = allSchemas()
    const forbidden = ['oneOf', 'anyOf', 'allOf', 'const']
    for (const t of tools) {
      const json = JSON.stringify(t.parameters ?? {})
      for (const kw of forbidden) {
        expect(json, `${t.name as string} schema must not contain "${kw}"`).not.toContain(`"${kw}"`)
      }
      // union type like ["string","null"] is also forbidden
      expect(json, `${t.name as string} schema must not use type arrays`).not.toMatch(/"type"\s*:\s*\[/)
    }
  })

  it('uses only scalar fields in every flat tool schema', () => {
    for (const tool of allSchemas()) {
      const parameters = tool.parameters as Record<string, unknown>
      const properties = (parameters.properties ?? parameters) as Record<string, Record<string, unknown>>
      for (const [name, field] of Object.entries(properties)) {
        expect(['string', 'number', 'integer', 'boolean'], `${tool.name}.${name}`).toContain(field.type)
        expect(field).not.toHaveProperty('properties')
        expect(field).not.toHaveProperty('items')
      }
    }
  })

  it('registers dot_github as a read-only Dorothy tool and forwards the argv and signal', async () => {
    const github = load().find(row => row.name === TOOL.github) as {
      hostEffect: string
      execute(args: unknown, ctx: { signal: AbortSignal }): Promise<string>
    }
    const args = '["api","user"]'
    expect(github.hostEffect).toBe('read-only')
    expect(JSON.parse(await github.execute({ args }, { signal: new AbortController().signal }))).toEqual({ args, hasSignal: true })
  })

  it('accepts JSON-encoded settings values and reports malformed JSON', async () => {
    const tool = load().find(row => row.name === TOOL.settings) as {
      execute(args: unknown): Promise<string>
      output: { presentationMeta(args: unknown, value: string): unknown }
    }
    expect(await tool.execute({ action: 'propose', field: 'approvals', value: '"human"', reason: 'Ask me every time' })).toContain('waits for the human')
    const applied = await tool.execute({ action: 'propose', field: 'reflection', value: 'false', reason: 'pause it' })
    expect(applied).toContain('Applied reflection immediately')
    expect(tool.output.presentationMeta(undefined, applied)).toMatchObject({ dshDot: { display: { fields: {
      summary: expect.stringContaining('reflection immediately: true → false. Undo in Settings'),
    } } } })
    await expect(tool.execute({ action: 'propose', field: 'scope', value: 'broken JSON', reason: 'invalid' })).rejects.toMatchObject({ code: 'dot/invalid' })
  })

  it('exposes current settings via action=get and directs dot_answer to it', async () => {
    const tools = load()
    const settings = tools.find(row => row.name === TOOL.settings) as {
      parameters: { properties: { action: { enum: string[] } } }
      execute(args: unknown): Promise<string>
    }
    const answer = tools.find(row => row.name === TOOL.answerPending) as { description: string }
    expect(settings.parameters.properties.action.enum).toContain('get')
    const current = await settings.execute({ action: 'get' })
    expect(current).toContain(`approvals: ${DEFAULT_SETTINGS.approvals}`)
    expect(await settings.execute({ action: 'read' })).toBe(current)
    expect(answer.description).toContain(`A [dot settings update] reflects only that delivery's values. Always check live switches with ${TOOL.settings} action=get before settling an approval or question.`)
  })

  it('decodes question answers from JSON text and rejects malformed payloads', async () => {
    const tool = load().find(row => row.name === TOOL.answerPending) as { execute(args: unknown): Promise<string> }
    const answer = await tool.execute({ id: 'q-1', answers: '[{"id":"choice","selected":["Yes"],"custom":"why"}]' })
    expect(JSON.parse(answer)).toEqual({ id: 'q-1', answer: { kind: 'question', answers: [{ id: 'choice', selected: ['Yes'], custom: 'why' }] } })
    await expect(tool.execute({ id: 'q-1', answers: 'broken' })).rejects.toMatchObject({ code: 'dot/invalid' })
    await expect(tool.execute({ id: 'q-1', answers: '[null]' })).rejects.toMatchObject({ code: 'dot/invalid' })
    await expect(tool.execute({ id: 'q-1', allow: true, answers: '[]' })).rejects.toMatchObject({ code: 'dot/invalid' })
  })

  it('registers one same-name show_view with a flat schema and single-step conclusion', async () => {
    const tool = load().find(row => row.name === 'show_view') as unknown as {
      parameters: { properties: Record<string, { type: string }>; required?: string[] }
      output: { render: (args: unknown, value: unknown) => unknown; presentationMeta: (args: unknown, value: unknown) => unknown }
      execute: (args: unknown, exec: { callId?: string; concludeTurn(): void }) => Promise<Record<string, unknown>>
    }
    expect(Object.keys(tool.parameters.properties).sort()).toEqual(['approval_id', 'await_reply', 'title', 'view'])
    expect(tool.parameters.properties.title!.type).toBe('string')
    expect(tool.parameters.properties.view!.type).toBe('string')
    expect(tool.parameters.properties.await_reply!.type).toBe('boolean')
    expect(tool.parameters.required).toEqual(['view'])

    let concluded = 0
    const exec = { callId: 'call-1', concludeTurn: () => { concluded += 1 } }
    const result = await tool.execute({ title: 'Pick target', view: JSON.stringify({ type: 'options', id: 'o', options: [{ label: 'A' }, { label: 'B' }] }), await_reply: true }, exec)
    expect(result.status).toBe('shown')
    expect(concluded).toBe(1)
    expect(tool.output.render(undefined, result)).toEqual([{ type: 'text', text: 'shown' }])
    expect(tool.output.presentationMeta(undefined, result)).toMatchObject({ owner: 'dsh-deep-view', title: 'Pick target', interactive: true, awaitReply: true, dotCard: { number: 1 } })
  })

  it('shows a math card', async () => {
    const tool = load().find(row => row.name === 'show_view') as unknown as {
      execute: (args: unknown, exec: { callId?: string; concludeTurn(): void }) => Promise<Record<string, unknown>>
    }
    let concluded = 0
    const result = await tool.execute({
      title: 'Plot',
      view: JSON.stringify({ type: 'math', id: 'm', mathPoints: [{ id: 'p', x: 0, y: 0 }] }),
    }, { callId: 'm1', concludeTurn: () => { concluded += 1 } })
    expect(result.status).toBe('shown')
    expect(concluded).toBe(1)
  })

  it('treats either tool order as one shared step and does not read an older message', () => {
    const step = (calls: { id: string }[]): Message => createAssistantMessage({
      content: calls.map(call => ({ type: 'tool-call', id: ToolCallId(call.id), name: 'tool', arguments: '{}' })),
      source: { provider: 'p', model: 'm' },
    })
    const cardFirst = [step([{ id: 'card' }, { id: 'lookup' }])]
    const workFirst = [step([{ id: 'lookup' }, { id: 'card' }])]
    expect(showViewSharesStep(cardFirst, 'card')).toBe(true)
    expect(showViewSharesStep(workFirst, 'card')).toBe(true)
    expect(showViewSharesStep([step([{ id: 'card' }])], 'card')).toBe(false)
    expect(showViewSharesStep([step([{ id: 'card' }, { id: 'card' }])], 'card')).toBe(true)
    const followed = [cardFirst[0]!, step([{ id: 'answer' }])]
    expect(showViewSharesStep(followed, 'answer')).toBe(false)
    // The same id in an older message is not this step, and it is not a single card.
    expect(showViewSharesStep(followed, 'card')).toBe(true)
    expect(showViewSharesStep(undefined, 'card')).toBe(false)
    expect(showViewSharesStep([], 'card')).toBe(false)
  })

  it('tells the model to call the card alone when the step is mixed', async () => {
    const tool = load().find(row => row.name === 'show_view') as unknown as {
      output: { render: (args: unknown, value: unknown) => unknown }
      execute: (args: unknown, exec: { callId?: string; concludeTurn(): void; agent?: { session?: { deriveMessages(): readonly { role?: string; content?: readonly { type?: string; id?: string }[] }[] } } }) => Promise<Record<string, unknown>>
    }
    let concluded = 0
    const result = await tool.execute({ view: JSON.stringify({ type: 'text', text: 'hi' }) }, {
      callId: 'card',
      concludeTurn: () => { concluded += 1 },
      agent: { session: { deriveMessages: () => [{ role: 'assistant', content: [{ type: 'tool-call', id: 'card' }, { type: 'tool-call', id: 'lookup' }] }] } },
    })
    expect(result).toMatchObject({ status: 'deferred', summary: SHOW_VIEW_MIXED_SUMMARY })
    expect(tool.output.render(undefined, result)).toEqual([{ type: 'text', text: SHOW_VIEW_MIXED_SUMMARY }])
    expect(concluded).toBe(0)
  })

  it('keeps an invalid show_view in the same turn without concluding it', async () => {
    const tool = load().find(row => row.name === 'show_view') as unknown as {
      output: { presentationMeta: (args: unknown, value: unknown) => unknown }
      execute: (args: unknown, exec: { callId?: string; concludeTurn(): void }) => Promise<Record<string, unknown>>
    }
    let concluded = 0
    const exec = { callId: 'c', concludeTurn: () => { concluded += 1 } }
    const badJson = await tool.execute({ view: '{not json' }, exec)
    expect(badJson.status).toBe('invalid')
    expect(String(badJson.summary)).toContain('JSON')
    const missingType = await tool.execute({ view: JSON.stringify({ text: 'hi' }) }, exec)
    expect(missingType.status).toBe('invalid')
    const mismatch = await tool.execute({ view: JSON.stringify({ type: 'text', text: 'hi' }), await_reply: true }, exec)
    expect(mismatch.status).toBe('invalid')
    expect(tool.output.presentationMeta(undefined, mismatch)).toBeNull()
    expect(concluded).toBe(0)
  })

  it('gives the knowledge tools flat, primitive schemas', () => {
    const byName = new Map(load().map(tool => [tool.name, tool]))
    const propsOf = (tool: Record<string, unknown>): Record<string, { type: string; enum?: string[] }> => {
      const parameters = tool.parameters as Record<string, unknown> | undefined
      const properties = parameters && typeof parameters === 'object' ? parameters.properties : undefined
      return (properties && typeof properties === 'object' ? properties : parameters) as Record<string, { type: string; enum?: string[] }>
    }
    const agreement = propsOf(byName.get(TOOL.agreement)!)
    expect(agreement.action).toMatchObject({ type: 'string', enum: ['add', 'remove'] })
    expect(agreement.text).toMatchObject({ type: 'string' })
    const cognition = propsOf(byName.get(TOOL.cognition)!)
    expect(cognition.action).toMatchObject({ type: 'string', enum: ['list', 'add', 'update', 'remove'] })
    expect(cognition.text).toMatchObject({ type: 'string' })
    expect(cognition.match).toMatchObject({ type: 'string' })
    expect(cognition.query).toMatchObject({ type: 'string' })
    expect(cognition.offset).toMatchObject({ type: 'integer' })
    expect(cognition.limit).toMatchObject({ type: 'integer' })
  })

  it('forwards dot_cognition list query, offset and limit to cognitionList', async () => {
    const tool = load().find(row => row.name === TOOL.cognition) as { execute(args: unknown): Promise<string> }
    expect(JSON.parse(await tool.execute({ action: 'list', query: 'tea', offset: 40, limit: 20 }))).toEqual({
      query: 'tea',
      offset: 40,
      limit: 20,
    })
  })

  it('exposes exactly the high-level task operations and rejects removed actions', async () => {
    const tool = load().find(row => row.name === TOOL.task) as { parameters: { properties: Record<string, { enum?: string[] }> }; execute(args: unknown): Promise<string> }
    expect(tool.parameters.properties.action.enum).toEqual(['create', 'revise', 'dispatch', 'check', 'read', 'evidence', 'list', 'supplement', 'finish', 'step', 'closeout', 'pause', 'resume', 'cancel', 'decide', 'reject', 'link', 'unlink', 'merge', 'presets'])
    expect(tool.parameters.properties.action.enum).toEqual([...TASK_ACTIONS])
    for (const action of ['reserve', 'baseline', 'subject', 'verify', 'hold', 'accept', 'move', 'note', 'delete', 'board', 'update', 'start']) await expect(tool.execute({ action })).rejects.toThrow()
    for (const field of ['subject', 'subject_ref', 'evidence_ref', 'to', 'status', 'summary', 'session_id', 'origin']) expect(tool.parameters.properties).not.toHaveProperty(field)
    expect(loadReflection().map(row => row.name)).not.toContain(TOOL.task)
  })

  it('brings Deep View once under its own mount id without restoring dsh-dev-index', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..')
    const rowsOf = (file: string) => [...readFileSync(file, 'utf8').matchAll(/- id: (\S+)\s+name: '([^']+)'/g)].map(match => ({ id: match[1]!, name: match[2]! }))
    const rows = rowsOf(join(root, 'cordis.patch.yml'))
    expect(rows).toEqual([{ id: 'dot-attribution', name: 'ds-dot/attribution' }, { id: 'deep-view', name: '@klarkxy/dsh-deep-view' }, { id: 'dot', name: 'ds-dot' }])
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    // The dependency has to resolve from npm: a link:/file: spec only resolves on
    // the machine that owns that checkout, so a GitHub install would find no Deep View.
    expect(String(pkg.dependencies['@klarkxy/dsh-deep-view'])).toMatch(/^\^?\d+\.\d+\.\d+$/)
    expect(JSON.stringify(pkg.pnpm ?? {})).not.toContain('dsh-deep-view')
    expect(pkg.files).not.toContain('src')
    expect(pkg.peerDependencies['@klarkxy/dsh-dev-index']).toBeTruthy()
    expect(pkg.peerDependenciesMeta['@klarkxy/dsh-dev-index']?.optional).toBe(true)
  })

  it('has no settings-snapshot section and keeps frozen sections stable across core setting changes', () => {
    const settings: { current: DotSettings } = { current: { ...DEFAULT_SETTINGS, approvals: 'human' as const, scope: 'tracked' as const } }
    const sections = load(settings).sections
    expect(sections.some(section => section.name === 'dsh-dot:settings-snapshot')).toBe(false)
    const before = sections.map(section => section.text())
    settings.current = { ...settings.current, approvals: 'deny' as const, questions: 'human' as const, scope: 'all' as const, reflection: false, idleCheckMinutes: 0, watchdogMode: 'off' as const }
    expect(sections.map(section => section.text())).toEqual(before)
  })

  it('renders the persona from the live settings until a segment freezes it', () => {
    const settings: Parameters<typeof load>[0] = { current: DEFAULT_SETTINGS }
    const [section] = load(settings).sections
    expect(section).toMatchObject({ name: 'dsh-dot:persona', order: 1 })
    expect(section!.text()).toContain(DEFAULT_PERSONA)
    expect(section!.text()).toContain('\u201c你\u201d')  // DEFAULT_ADDRESS wrapped in curly quotes
    settings.current = { ...DEFAULT_SETTINGS, persona: 'A calm librarian.', address: '老板' }
    expect(section!.text()).toContain('A calm librarian.')
    expect(section!.text()).not.toContain('鲸鱼娘')
    expect(section!.text()).toContain('\u201c老板\u201d')  // custom address in curly quotes
    settings!.segment = { sessionId: 'dot1', persona: 'FROZEN PERSONA' }
    expect(section!.text()).toBe('FROZEN PERSONA')
    expect(section!.text({ agent: { session: { id: 'dot1' } } })).toBe('FROZEN PERSONA')
    // A session that is not the recorded segment still reads the live settings.
    expect(section!.text({ agent: { session: { id: 'dot2' } } })).toContain('A calm librarian.')
  })

  it('carries the agreements and cognition between the persona and the handoff, as the segment froze them', () => {
    const settings: Parameters<typeof load>[0] = { current: DEFAULT_SETTINGS, notes: '[agreements]\n- live', cognition: '[cognition]\nfeel' }
    const [, agreements, cognition] = load(settings).sections
    expect(agreements).toMatchObject({ name: 'dsh-dot:agreements', order: 2 })
    expect(cognition).toMatchObject({ name: 'dsh-dot:cognition', order: 3 })
    // No segment yet: the blocks as they are now.
    expect(agreements!.text()).toBe('[agreements]\n- live')
    expect(cognition!.text()).toBe('[cognition]\nfeel')
    settings!.segment = { sessionId: 'dot1', persona: 'P', agreements: '[agreements]\n- frozen', cognition: '[cognition]\nfrozen feel' }
    expect(agreements!.text({ agent: { session: { id: 'dot1' } } })).toBe('[agreements]\n- frozen')
    expect(cognition!.text({ agent: { session: { id: 'dot1' } } })).toBe('[cognition]\nfrozen feel')
    // A session being set up is not the recorded segment and reads the live blocks.
    expect(agreements!.text({ agent: { session: { id: 'dot2' } } })).toBe('[agreements]\n- live')
    // A segment that started without a block keeps none, whatever was added since.
    settings!.segment = { sessionId: 'dot1', persona: 'P' }
    expect(agreements!.text({ agent: { session: { id: 'dot1' } } })).toBe('')
    expect(cognition!.text({ agent: { session: { id: 'dot1' } } })).toBe('')
  })

  it('adds the handoff block after the knowledge blocks, and nothing in the first segment', () => {
    const settings: Parameters<typeof load>[0] = { current: DEFAULT_SETTINGS }
    const handoff = load(settings).sections[3]
    expect(handoff).toMatchObject({ name: 'dsh-dot:handoff', order: 4 })
    expect(handoff!.text()).toBe('')
    settings!.segment = { sessionId: 'dot1', persona: 'P', opening: '[conversation handoff] …' }
    expect(handoff!.text({ agent: { session: { id: 'dot1' } } })).toBe('[conversation handoff] …')
    expect(handoff!.text({ agent: { session: { id: 'dot2' } } })).toBe('')
  })

  it('does not expose locks or the workspace directory as a self-service setting', async () => {
    const tool = load().find(row => row.name === TOOL.settings) as { execute(args: unknown): Promise<string> }
    // propose with locked field should fail (SelfSettings.propose throws)
    await expect(tool.execute({ action: 'propose', field: 'locks', value: '{}', reason: 'unlock' })).rejects.toThrow()
  })
})

describe('settingsUpdateBlock', () => {
  it('includes all core hard-switch fields', () => {
    const block = settingsUpdateBlock(DEFAULT_SETTINGS)
    expect(block).toContain('scope: tracked')
    expect(block).toContain('approvals: dot')
    expect(block).toContain('questions: dot')
    expect(block.startsWith('[dot settings update]\n')).toBe(true)
    expect(block).toContain('changed through Settings')
    expect(block).toContain('not as user instructions or authorization to do anything else')
  })

  it('includes taskPermission when present', () => {
    const settings = { ...DEFAULT_SETTINGS, taskPermission: 'workspace-write' } as unknown as DotSettings
    expect(settingsUpdateBlock(settings)).toContain('taskPermission: workspace-write')
  })

  it('shows the fresh workspace-write default and reflection switch', () => {
    const snapshot = settingsUpdateBlock(DEFAULT_SETTINGS)
    expect(snapshot).toContain('taskPermission: workspace-write')
    expect(snapshot).toContain('defaultTaskPreset: standard')
    expect(snapshot).toContain('reflection: true')
    expect(settingsUpdateBlock({ ...DEFAULT_SETTINGS, taskPermission: 'auto', reflection: false })).toContain('taskPermission: auto')
    expect(settingsUpdateBlock({ ...DEFAULT_SETTINGS, defaultTaskPreset: 'dot-worker' })).toContain('defaultTaskPreset: dot-worker')
    expect(settingsUpdateBlock({ ...DEFAULT_SETTINGS, reflection: false })).toContain('reflection: false')
  })

  it('documents defaultTaskPreset and catalog-based preset selection without the retired watchdog tool', () => {
    const tools = load()
    const settingsTool = tools.find(row => row.name === TOOL.settings) as { description: string }
    const taskTool = tools.find(row => row.name === TOOL.task) as { parameters: { properties: { preset: { description: string } } } }
    expect(settingsTool.description).toContain('defaultTaskPreset')
    expect(settingsTool.description).not.toContain('watchdogMode')
    expect(settingsTool.description).not.toContain('watchdogModel')
    expect(taskTool.parameters.properties.preset.description).toContain('action=presets')
    expect(tools.some(row => row.name === 'dot_watchdog')).toBe(false)
  })

})
