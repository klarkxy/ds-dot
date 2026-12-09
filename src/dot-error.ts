import { HarnessError } from '@deepseek-ai/dsh-llm'

export class DotError extends HarnessError {
  constructor(code: string, message: string) { super(message, code) }
}
