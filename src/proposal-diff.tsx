import type { RecipeProposalView } from './contracts.ts'
import type { CopyLocale } from './ui-copy.ts'
import { t } from './ui-copy.ts'
import { mergedRecipeBody } from './recipes.ts'

/** The display form of one requirement: text plus the flags a revise can flip. */
export function requirementSummary(row: import('./work.ts').Requirement): string {
  return `${row.text}${row.required ? '' : ' (optional)'}${row.scenarios?.length ? ` [${row.scenarios.map(item => item.when).join('; ')}]` : ''}`
}

/** Old→new for one text field; added/removed/changed lines for the lists — always diffed against the body approve would save. */
export function ProposalDiff({ locale, proposal }: { locale: CopyLocale; proposal: RecipeProposalView }) {
  const base = proposal.base ?? { goal: '', requirementsFromGoal: false, requirements: [], constraints: [] }
  const merged = mergedRecipeBody(base, proposal.patch ?? {})
  const rows: { label: string; before?: string; after?: string; added?: readonly string[]; removed?: readonly string[]; changed?: readonly { before: string; after: string }[] }[] = []
  if (merged.goal !== base.goal) rows.push({ label: t(locale, 'proposalGoal'), before: base.goal, after: merged.goal })
  if ((merged.notes ?? '') !== (base.notes ?? '')) rows.push({ label: t(locale, 'proposalNotes'), before: base.notes ?? '', after: merged.notes ?? '' })
  {
    const want = merged.requirements
    const have = base.requirements
    const added = want.filter(row => !have.some(old => old.requirementRef === row.requirementRef)).map(requirementSummary)
    const removed = have.filter(old => !want.some(row => row.requirementRef === old.requirementRef)).map(requirementSummary)
    const changed = want.flatMap(row => {
      const old = have.find(item => item.requirementRef === row.requirementRef)
      return old && JSON.stringify(old) !== JSON.stringify(row) ? [{ before: requirementSummary(old), after: requirementSummary(row) }] : []
    })
    if (added.length > 0 || removed.length > 0 || changed.length > 0) rows.push({ label: t(locale, 'proposalRequirements'), added, removed, changed })
  }
  {
    const want = merged.constraints ?? []
    const have = base.constraints ?? []
    const added = want.filter(row => !have.some(old => old.constraintRef === row.constraintRef)).map(row => row.text)
    const removed = have.filter(old => !want.some(row => row.constraintRef === old.constraintRef)).map(row => row.text)
    const changed = want.flatMap(row => {
      const old = have.find(item => item.constraintRef === row.constraintRef)
      return old && old.text !== row.text ? [{ before: old.text, after: row.text }] : []
    })
    if (added.length > 0 || removed.length > 0 || changed.length > 0) rows.push({ label: t(locale, 'proposalConstraints'), added, removed, changed })
  }
  if (rows.length === 0) return null
  return (
    <div className="dsh-dot-recipe-proposal-diff">
      {rows.map((row, index) => (
        <div key={`${row.label}-${index}`} className="dsh-dot-recipe-proposal-field">
          <span className="dsh-ui-meta">{row.label}</span>
          {row.before !== undefined ? <span className="dsh-ui-meta dsh-dot-recipe-diff-change">«{row.before}» → «{row.after}»</span> : null}
          {row.changed?.map(pair => <span key={`~${pair.before}`} className="dsh-ui-meta dsh-dot-recipe-diff-change">«{pair.before}» → «{pair.after}»</span>)}
          {row.added?.map(text => <span key={`+${text}`} className="dsh-ui-meta dsh-dot-recipe-diff-add">+ {text}</span>)}
          {row.removed?.map(text => <span key={`-${text}`} className="dsh-ui-meta dsh-dot-recipe-diff-remove">− {text}</span>)}
        </div>
      ))}
    </div>
  )
}
