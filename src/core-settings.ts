/** Core hard-switch settings whose acknowledged values are durable delivery state. */
import { z } from 'zod'
import { DEFAULT_SETTINGS, TASK_PRESET_OPTIONS, WATCHDOG_MODES, type DotSettings } from './contracts.ts'

export type DotCoreSettingsSnapshot = Pick<DotSettings, 'scope' | 'approvals' | 'questions' | 'taskPermission' | 'defaultTaskPreset' | 'reflection' | 'idleCheckMinutes' | 'watchdogMode'>

export const CORE_SETTINGS_KEYS = ['scope', 'approvals', 'questions', 'taskPermission', 'defaultTaskPreset', 'reflection', 'idleCheckMinutes', 'watchdogMode'] as const

export function coreSettingsSnapshot(settings: DotSettings): DotCoreSettingsSnapshot {
  return {
    scope: settings.scope,
    approvals: settings.approvals,
    questions: settings.questions,
    taskPermission: settings.taskPermission,
    defaultTaskPreset: settings.defaultTaskPreset ?? DEFAULT_SETTINGS.defaultTaskPreset,
    reflection: settings.reflection,
    idleCheckMinutes: settings.idleCheckMinutes,
    watchdogMode: settings.watchdogMode,
  }
}

export function sameCoreSettings(left: DotCoreSettingsSnapshot, right: DotCoreSettingsSnapshot): boolean {
  return CORE_SETTINGS_KEYS.every(key => left[key] === right[key])
}

/** Strict durable shape: exactly the eight acknowledged current values, no partial or unknown rows. */
export const coreSettingsSnapshotSchema = z.object({
  scope: z.enum(['all', 'tracked']),
  approvals: z.enum(['dot', 'human', 'deny']),
  questions: z.enum(['dot', 'human', 'off']),
  taskPermission: z.enum(['workspace-write', 'danger-full-access', 'safe-auto', 'auto']),
  defaultTaskPreset: z.enum(TASK_PRESET_OPTIONS),
  reflection: z.boolean(),
  idleCheckMinutes: z.number().int().min(0).max(1440),
  watchdogMode: z.enum(WATCHDOG_MODES),
}).strict()
