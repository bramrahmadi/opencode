import type { GrepMatch } from "@company/context/src/reads/grep"
import { DEFAULT_GREP_LIMITS, formatGrep } from "@company/context/src/reads/grep"

/** The part of the host grep tool's match output the formatter needs. */
export interface GrepOutputMatch {
  entry: { path: string }
  line: number
  text: string
}

export function toGrepMatches(matches: readonly GrepOutputMatch[]): GrepMatch[] {
  return matches.map((match) => ({ file: match.entry.path, line: match.line, text: match.text }))
}

/** Groups matches by file under the default limits, replacing the host's own rendering. */
export function formatGrepResult(matches: readonly GrepOutputMatch[]): string {
  return formatGrep(toGrepMatches(matches), DEFAULT_GREP_LIMITS)
}
