import type { Extractor } from "@company/context/src/discovery/index"
import { RepoMapIndex } from "@company/context/src/discovery/index"
import type { Tokenizer } from "@company/context/src/tokens/tokenizer"
import { Effect } from "effect"
import type { SessionState } from "./state"

export interface RepoMapOptions {
  root: string
  tokenizer: Tokenizer
  budget: number
  cachePath: string
  extractor: Extractor
  excludes?: readonly string[]
}

/** Starts the session's repo map build once and logs a failed build; later calls are no-ops. */
export function ensureRepoMap(state: SessionState, options: RepoMapOptions): Effect.Effect<void> {
  if (state.repoMapStarted) return Effect.void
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
  return Effect.tryPromise(() => index.ready()).pipe(
    Effect.catchCause((cause) => Effect.logWarning("context plugin: repo map build failed", cause)),
    Effect.forkDetach({ startImmediately: true }),
    Effect.asVoid,
  )
}

export function repoMapText(state: SessionState): string | null {
  return state.repoMap?.snapshot() ?? null
}
