/** Shared runtime type-narrowing helpers for untrusted payloads and records. */

export type Rec = Record<string, unknown>

export function isRecord(value: unknown): value is Rec {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function asRecord(value: unknown): Rec | undefined {
  return isRecord(value) ? value : undefined
}

export function finiteNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function nonNegativeNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function strOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error'
}
