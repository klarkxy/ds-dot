/**
 * The card dot shows for an approval or an install proposal. Deep View 0.4
 * retired the confirm control, so the card is its text dump plus one submit
 * per decision, and the submit id the human presses is the decision.
 */
import type { ViewNode } from '@klarkxy/dsh-deep-view/contracts'
import type { ApprovalCardCopy } from './i18n/types.ts'

const DECISIONS = { deny: false, approve: true } as const
type Decision = keyof typeof DECISIONS

export function approvalCardView(text: string, copy: Pick<ApprovalCardCopy, 'approve' | 'deny'>): ViewNode {
  return { type: 'stack', children: [
    { type: 'text', text },
    { type: 'row', children: [
      { type: 'submit', id: 'deny', label: copy.deny },
      { type: 'submit', id: 'approve', label: copy.approve },
    ] },
  ] }
}

/** true to approve, false to deny, undefined for an answer that is not a decision. */
export function approvalDecision(action: string): boolean | undefined {
  return Object.hasOwn(DECISIONS, action) ? DECISIONS[action as Decision] : undefined
}

function isDecisionRow(node: ViewNode): boolean {
  const ids = node.type === 'row' && Array.isArray(node.children)
    ? node.children.map(child => child.type === 'submit' ? child.id : undefined)
    : []
  return ids.length === 2 && ids[0] === 'deny' && ids[1] === 'approve'
}

/** The deny label of a view shaped like approvalCardView, or undefined for any other view. */
export function approvalDenyLabel(view: ViewNode): string | undefined {
  if (view.type !== 'stack' || !Array.isArray(view.children)) return undefined
  const rows = view.children.filter(child => child.type !== 'text')
  if (rows.length !== 1 || !isDecisionRow(rows[0]!)) return undefined
  return rows[0]!.children![0]!.label ?? ''
}
