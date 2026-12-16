/**
 * When Dorothy should leave an approval to Safe Auto instead of relaying it
 * herself. Safe Auto answers every request of a session its overlay covers,
 * so a relay would only duplicate the decision; deny-all routing still wins for native-pinned runs.
 */
import type { TaskPermission } from './contracts.ts'

/** Permission Dorothy intends for a tracked run session. */
export type IntendedRunPermission = TaskPermission | 'read-only'

interface SafeAutoDeferral {
  /** `safeAutoRuntime.sessionActive(sessionId)` */
  readonly overlayActive: boolean
  /**
   * Permission Dorothy pinned on this session's run (`'read-only'` for
   * read-only/review runs). Absent for human sessions and for pre-0.4.1
   * records that only stored `read` | `write`.
   */
  readonly intendedPermission: IntendedRunPermission | undefined
  /** Dorothy's approval route is deny-all (`approvals=deny`). */
  readonly denyAll: boolean
}

/**
 * Skip Dorothy's approval relay whenever Safe Auto is answering the session,
 * except for read-only runs (whose approvals need Dorothy's guard) and
 * native-permission runs under deny-all routing.
 */
export function shouldDeferApprovalToSafeAuto(input: SafeAutoDeferral): boolean {
  if (!input.overlayActive) return false
  const intended = input.intendedPermission
  if (intended === 'read-only') return false
  if (intended === 'workspace-write' || intended === 'danger-full-access' || intended === 'auto') return !input.denyAll
  return true
}
