export interface WrapClientInput {
  readonly pkg: string
  readonly entry: { readonly spec: string; readonly body: string }
  readonly chunks: ReadonlyArray<{ readonly spec: string; readonly body: string }>
}
export function wrapClientBundle(input: WrapClientInput): { files: Record<string, string> }
