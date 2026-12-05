import { relativePhysicalPath } from './work.ts'

/** Compare directory boundaries using the platform's path semantics. */
export function directoriesConflict(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  return relativePhysicalPath(a, b, platform) !== undefined || relativePhysicalPath(b, a, platform) !== undefined
}
