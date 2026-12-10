/**
 * Official starter recipes for common task kinds (Refs #144, #157).
 *
 * Pure catalog using the existing RecipeBody contract — no storage schema
 * changes, no global prompt router, and no extra approval cards. Playbook
 * discipline from pstack (investigation, bug-fix, feature, interrogate) and
 * Foreman / Debt-Collector patterns live directly in requirements, scenarios,
 * and notes.
 */
import type { RecipeBody, RecipeRecord } from './contracts.ts'

export const STARTER_RECIPE_SLUGS = ['investigation', 'bug-fix', 'feature', 'review'] as const
export type StarterRecipeSlug = (typeof STARTER_RECIPE_SLUGS)[number]

export const EXTRA_RECIPE_PATTERN_SLUGS = ['debt-collector'] as const
export type ExtraRecipePatternSlug = (typeof EXTRA_RECIPE_PATTERN_SLUGS)[number]
export type RecipePatternSlug = StarterRecipeSlug | ExtraRecipePatternSlug

export interface StarterRecipeSpec {
  readonly slug: RecipePatternSlug
  readonly name: string
  /** Optional default dispatch role when dot_task dispatches a change tagged with this recipe. */
  readonly defaultRole?: 'review'
  readonly body: Omit<RecipeBody, 'dir'>
}

export const STARTER_RECIPES: readonly StarterRecipeSpec[] = [
  {
    slug: 'investigation',
    name: 'starter:investigation',
    body: {
      goal: 'Investigate the target mechanism and current behavior, returning a read-only findings report backed by workspace evidence pointers.',
      requirementsFromGoal: false,
      requirements: [
        {
          requirementRef: 'inv-mechanism',
          text: 'Trace the live implementation and explain the actual mechanism and current state.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'inv-evidence-pointers',
              given: 'A read-only workspace inspection',
              when: 'Findings are reported',
              then: 'Every factual claim cites exact file:line paths or runnable read-only command outputs, and unverified guesses are labeled as hypotheses.',
            },
          ],
        },
        {
          requirementRef: 'inv-readonly',
          text: 'Leave the workspace completely unmodified.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'inv-no-edits',
              given: 'access is read',
              when: 'The investigation finishes',
              then: 'Zero files are created, edited, or deleted in the workspace.',
            },
          ],
        },
      ],
      constraints: [
        { constraintRef: 'inv-no-writes', text: 'Read-only inspection: do not edit files, commit, push, publish, or spend money.' },
      ],
      notes: [
        'Playbook: pstack investigation.',
        'Trace the live code paths, config, and tests before drawing conclusions.',
        'Cite exact file:line locations, command lines, and observed outputs as evidence pointers.',
        'Separate confirmed observations from hypotheses; do not modify workspace files.',
      ].join('\n'),
      access: 'read',
    },
  },
  {
    slug: 'bug-fix',
    name: 'starter:bug-fix',
    body: {
      goal: 'Reproduce the reported defect with a failing check, apply the minimal root-cause fix inside write scope, and verify the fix with runnable commands.',
      requirementsFromGoal: false,
      requirements: [
        {
          requirementRef: 'bug-repro',
          text: 'Reproduce the defect before applying the fix so the failing check is recorded.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'bug-repro-command',
              given: 'The unpatched workspace',
              when: 'The targeted reproduction command or regression test runs',
              then: 'It fails on the reported defect with recorded command and output before any fix is applied.',
            },
          ],
        },
        {
          requirementRef: 'bug-verified-fix',
          text: 'Fix the root cause inside write scope and prove the fix with runnable verification.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'bug-post-fix-check',
              given: 'The minimal root-cause patch applied within write scope',
              when: 'The reproduction command and relevant test/typecheck commands re-run',
              then: 'The reproduction passes with recorded command, exit code, and output (never a proxy claim like "tests passed").',
            },
          ],
        },
      ],
      constraints: [
        { constraintRef: 'bug-no-publish', text: 'Do not publish releases, spend money, or weaken existing tests/typechecks to hide failures.' },
      ],
      notes: [
        'Playbook: pstack bug-fix.',
        'Reproduce first so the failing check enters history before editing.',
        'Fix the root cause rather than masking symptoms; keep the patch minimal and inside write scope.',
        'Report exact verification commands, exit status, and key output lines.',
      ].join('\n'),
      access: 'write',
    },
  },
  {
    slug: 'feature',
    name: 'starter:feature',
    body: {
      goal: 'Name the data shapes and verifiable acceptance scenarios first, implement the feature within write scope, and verify every scenario with runnable checks.',
      requirementsFromGoal: false,
      requirements: [
        {
          requirementRef: 'feat-contract',
          text: 'Define explicit data shapes, boundaries, and write scope before writing implementation code.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'feat-shapes-named',
              given: 'The task requirements and workspace contracts',
              when: 'Implementation begins',
              then: 'New or changed types, inputs, outputs, and affected files are explicitly named and kept within write scope.',
            },
          ],
        },
        {
          requirementRef: 'feat-verified',
          text: 'Verify every acceptance scenario with runnable commands or concrete deliverable paths.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'feat-runnable-proof',
              given: 'The feature implementation and its unit/integration tests',
              when: 'The verification commands run',
              then: 'Each scenario is backed by exact command output or deliverable file path rather than a proxy summary.',
            },
          ],
        },
      ],
      constraints: [
        { constraintRef: 'feat-boundaries', text: 'Stay inside declared write scope; do not publish releases or spend money without explicit authorization.' },
      ],
      notes: [
        'Playbook: pstack feature.',
        'Foreman pattern (#157): lock the exact [Surface] (types, interfaces, exported signatures, and file boundaries) before implementing so downstream files stay coherent.',
        'Name data shapes, invariants, and write-scope boundaries before implementing.',
        'Keep scenarios concrete and runnable (command + expected output or deliverable path).',
        'Avoid speculative scope expansion; report concrete verification output for every scenario.',
      ].join('\n'),
      access: 'write',
    },
  },
  {
    slug: 'review',
    name: 'starter:review',
    defaultRole: 'review',
    body: {
      goal: 'Independently review the current delivery in read-only mode and report reproducible findings with commands, outputs, and violated scenarios.',
      requirementsFromGoal: false,
      requirements: [
        {
          requirementRef: 'rev-reproducible',
          text: 'Every blocking finding must be proven by a runnable check with command, output, and violated scenario.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'rev-evidence-bound',
              given: 'A read-only review run over the current delivery',
              when: 'Findings are written to the review report',
              then: 'Each blocking finding cites the exact command, observed output, broken scenario, and stable evidence pointer; unrun concerns are labeled as hypotheses only and cannot block alone.',
            },
          ],
        },
        {
          requirementRef: 'rev-boundaries',
          text: 'Never edit code, alter the work-order contract, or declare final acceptance on Dorothy\'s behalf.',
          required: true,
          scenarios: [
            {
              scenarioRef: 'rev-readonly-no-verdict',
              given: 'role=review and access=read',
              when: 'The review completes',
              then: 'Zero files or work-order fields are modified, and the report hands findings back to Dorothy for disposition.',
            },
          ],
        },
      ],
      constraints: [
        { constraintRef: 'rev-readonly', text: 'Read-only independent review: do not modify code, change the work order, or announce acceptance on Dorothy\'s behalf.' },
      ],
      notes: [
        'Playbook: pstack interrogate (default role=review, read-only).',
        'Every finding must be reproducible: state the command run, observed output, and which scenario it violates.',
        'Unrun suspicions must be labeled as hypotheses and cannot act as standalone stop-the-line blockers.',
        'Reference only stable evidence pointers (see #66); do not edit code, edit the work order, or declare acceptance.',
      ].join('\n'),
      access: 'read',
    },
  },
]

/**
 * Post-delivery Debt-Collector pattern (#157): opt-in cleanup recipe kept
 * outside the 4 default starters so default imports stay minimal while
 * targeted `findStarterRecipe('debt-collector')` imports remain available.
 */
export const DEBT_COLLECTOR_PATTERN: StarterRecipeSpec = {
  slug: 'debt-collector',
  name: 'starter:debt-collector',
  body: {
    goal: 'Perform a behavior-preserving post-delivery cleanup pass inside write scope: remove dead code, tighten overly broad types, and prove zero regressions with runnable checks.',
    requirementsFromGoal: false,
    requirements: [
      {
        requirementRef: 'debt-cleanup',
        text: 'Remove unused helpers, dead branches, and redundant glue introduced during recent changes without altering external behavior.',
        required: true,
        scenarios: [
          {
            scenarioRef: 'debt-no-behavior-change',
            given: 'A recently delivered feature or refactor inside write scope',
            when: 'Dead code, duplicate helpers, or loose types are cleaned up',
            then: 'Public contracts, data schemas, and runtime behavior remain unchanged.',
          },
        ],
      },
      {
        requirementRef: 'debt-verified',
        text: 'Prove zero regressions with runnable test and typecheck commands.',
        required: true,
        scenarios: [
          {
            scenarioRef: 'debt-checks-green',
            given: 'The cleanup patch applied within write scope',
            when: 'Typecheck and targeted test suites run',
            then: 'Every check passes with exact recorded command and output.',
          },
        ],
      },
    ],
    constraints: [
      { constraintRef: 'debt-no-feature-creep', text: 'Cleanup only: do not add new features, change persisted schemas, or expand write scope.' },
    ],
    notes: [
      'Pattern: Debt-Collector (#157).',
      'Delete dead code, unused exports, and duplicate wrappers instead of adding abstraction layers.',
      'Never mix new feature behavior into a cleanup pass; prove zero regressions with runnable checks.',
    ].join('\n'),
    access: 'write',
  },
}

export const EXTRA_RECIPE_PATTERNS: readonly StarterRecipeSpec[] = [DEBT_COLLECTOR_PATTERN]

const BY_REF = new Map<string, StarterRecipeSpec>(
  [...STARTER_RECIPES, ...EXTRA_RECIPE_PATTERNS].flatMap(spec => [
    [spec.slug.toLowerCase(), spec],
    [spec.name.toLowerCase(), spec],
  ]),
)

/** Look up an official starter recipe or opt-in pattern by slug (`review`, `debt-collector`) or canonical name (`starter:review`). */
export function findStarterRecipe(ref: string): StarterRecipeSpec | undefined {
  const key = ref.trim().toLowerCase()
  return key ? BY_REF.get(key) : undefined
}

const REVIEW_STARTER_MARKER = /^Playbook: pstack interrogate \(default role=review, read-only\)\./m

/**
 * Default dispatch role for a recipe without adding a persisted schema field:
 * returns `'review'` when the recipe is the official independent-review starter
 * (matched by canonical name or its anchored starter playbook header).
 */
const BY_CANONICAL_NAME = new Map<string, StarterRecipeSpec>(
  [...STARTER_RECIPES, ...EXTRA_RECIPE_PATTERNS].map(spec => [spec.name.toLowerCase(), spec]),
)

export function starterDefaultRole(recipe: Pick<RecipeRecord, 'name' | 'notes'> | undefined): 'review' | undefined {
  if (!recipe) return undefined
  const key = recipe.name.trim().toLowerCase()
  const byCanonical = BY_CANONICAL_NAME.get(key)
  if (byCanonical?.defaultRole) return byCanonical.defaultRole
  if (recipe.notes && REVIEW_STARTER_MARKER.test(recipe.notes)) return 'review'
  return undefined
}

/** Materialize a starter recipe or pattern body with a concrete absolute directory. */
export function materializeStarterBody(spec: StarterRecipeSpec, dir: string): RecipeBody {
  return { ...spec.body, dir }
}
