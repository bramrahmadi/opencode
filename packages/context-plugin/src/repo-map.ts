import type { Extractor } from "@company/context/src/discovery/index"
import { RepoMapIndex } from "@company/context/src/discovery/index"
import type { Tokenizer } from "@company/context/src/tokens/tokenizer"
import type { SessionState } from "./state"

export interface RepoMapOptions {
  root: string
  tokenizer: Tokenizer
  budget: number
  cachePath: string
  extractor: Extractor
  excludes?: readonly string[]
}

/** Starts the session's repo map build once; later calls are no-ops. */
export function ensureRepoMap(state: SessionState, options: RepoMapOptions): void {
  if (state.repoMapStarted) return
  state.repoMapStarted = true
  const index = new RepoMapIndex({
    root: options.root,
    tokenizer: options.tokenizer,
    budgetTokens: options.budget,
    cachePath: options.cachePath,
    extractor: options.extractor,
    excludes: options.excludes,
  })
  state.repoMap = index
  index.start()
}

export function repoMapText(state: SessionState): string | null {
  return state.repoMap?.snapshot() ?? null
}
