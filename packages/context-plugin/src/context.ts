import type { SessionEntry } from "@company/context/src/memory/eviction"
import { planBoundary, type BoundaryPlan } from "@company/context/src/memory/boundary"
import { renderPlan, seedPlanFromHandoff } from "@company/context/src/memory/plan-file"
import { buildOrientation } from "@company/context/src/memory/reorientation"
import type { Tokenizer } from "@company/context/src/tokens/tokenizer"
import { Effect, Result } from "effect"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import type { PluginConfig } from "./config"
import { stubReadResults, toSessionEntries } from "./messages"
import type { SessionState } from "./state"

export interface ContextPolicyInput {
  state: SessionState
  config: PluginConfig
  messages: unknown[]
  system: unknown[]
  tokenizer: Tokenizer
  windowTokens: number
  maxOutputTokens: number
  repoMap: string | null
  planText: string
  originalRequest: string
  requestTokens: number
}

export interface ContextPolicyResult {
  boundary: BoundaryPlan
  evicted: string[]
}

export const REPO_MAP_MARKER = "<!-- ctx:repo-map -->"
export const PLAN_MARKER = "<!-- ctx:plan -->"
export const ORIENTATION_MARKER = "<!-- ctx:orientation -->"

const ORIENTATION_FILE_INDEX_BUDGET = 2000

const textOf = (part: unknown): string | undefined => {
  if (typeof part === "string") return part
  if (typeof part !== "object" || part === null || !("text" in part)) return undefined
  const text = (part as { text: unknown }).text
  return typeof text === "string" ? text : undefined
}

const hasMarker = (system: readonly unknown[], marker: string): boolean =>
  system.some((part) => textOf(part)?.includes(marker))

const inject = (system: unknown[], marker: string, text: string): boolean => {
  if (text === "" || hasMarker(system, marker)) return false
  system.push({ type: "text", text: `${marker}\n${text}` })
  return true
}

const isMissing = (cause: unknown): boolean =>
  typeof cause === "object" && cause !== null && "code" in cause && (cause as { code?: unknown }).code === "ENOENT"

/**
 * Reads PLAN.md under the project root, seeding it from the first user message and writing it
 * back when missing. Any other read failure is logged and leaves the plan empty: an unreadable
 * plan is never overwritten. `plan: false` returns no plan and leaves the file untouched.
 */
export const loadPlan = (config: PluginConfig, seed: string): Effect.Effect<string> => {
  if (!config.plan) return Effect.succeed("")
  const path = resolve(config.root, ".context/PLAN.md")
  return Effect.gen(function* () {
    const existing = yield* Effect.tryPromise({
      try: () => readFile(path, "utf8"),
      catch: (cause) => cause,
    }).pipe(Effect.result)
    if (Result.isSuccess(existing)) return existing.success
    if (!isMissing(existing.failure)) {
      yield* Effect.logWarning(`context plugin: cannot read ${path}`, existing.failure)
      return ""
    }
    const text = renderPlan(seedPlanFromHandoff(seed))
    yield* Effect.tryPromise(async () => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text, "utf8")
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning(`context plugin: cannot write ${path}`, cause)),
    )
    return text
  })
}

/**
 * toSessionEntries leaves tokens at 0; the request size is measured once by countRequest.
 * The measured total is spread over the entries by message text share so eviction still
 * compares entries by their real relative size.
 */
const withMeasuredTokens = (
  entries: SessionEntry[],
  messages: readonly unknown[],
  requestTokens: number,
  tokenizer: Tokenizer,
): SessionEntry[] => {
  if (entries.length === 0) return entries
  const weights = entries.map((entry) => {
    const message = messages[entry.turn - 1]
    return message === undefined ? 0 : tokenizer.count(JSON.stringify(message) ?? "")
  })
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  if (total === 0) return entries.map((entry) => ({ ...entry, tokens: Math.round(requestTokens / entries.length) }))
  return entries.map((entry, index) => ({ ...entry, tokens: Math.round((weights[index] / total) * requestTokens) }))
}

/** Only the oldest contiguous run of evicted reads is stubbed, so eviction never skips an older read to stub a newer one. */
const oldestEvictedPrefix = (entries: readonly SessionEntry[], evict: readonly string[]): string[] => {
  const wanted = new Set(evict)
  const kept: string[] = []
  for (const entry of entries) {
    if (entry.kind !== "read") continue
    if (!wanted.has(entry.id)) break
    kept.push(entry.id)
  }
  return kept
}

export function applyContextPolicy(input: ContextPolicyInput): ContextPolicyResult {
  const { state, config, messages, system, tokenizer } = input
  const entries = withMeasuredTokens(toSessionEntries(messages), messages, input.requestTokens, tokenizer)
  const planned = planBoundary({
    entries,
    windowTokens: input.windowTokens,
    maxOutputTokens: input.maxOutputTokens,
    boundaryFraction: config.boundaryFraction,
    keepLastFiles: config.keepLastFiles,
    keepLastTurns: config.keepLastTurns,
  })

  const evicted = config.eviction && planned.kind !== "none" ? oldestEvictedPrefix(entries, planned.evict) : []
  // An evict plan whose prefix is empty would do nothing; ask for compaction instead.
  const boundary: BoundaryPlan =
    planned.kind === "evict" && evicted.length === 0
      ? { kind: "compact", evict: [], keepLastTurns: config.keepLastTurns }
      : planned
  if (evicted.length > 0) stubReadResults(messages, evicted)

  if (config.repoMap && input.repoMap !== null) inject(system, REPO_MAP_MARKER, input.repoMap)
  if (config.plan && input.planText !== "") inject(system, PLAN_MARKER, input.planText)
  if (config.reorientation && state.reorientPending) {
    // The orientation repeats the map and plan only when they are not already in the request.
    const orientation = buildOrientation(
      {
        originalRequest: input.originalRequest,
        plan: hasMarker(system, PLAN_MARKER) ? "" : input.planText,
        repoMap: hasMarker(system, REPO_MAP_MARKER) ? "" : (input.repoMap ?? ""),
        fileIndex: state.index.render(ORIENTATION_FILE_INDEX_BUDGET, (text) => tokenizer.count(text)),
      },
      (text) => tokenizer.count(text),
    )
    inject(system, ORIENTATION_MARKER, orientation)
    state.reorientPending = false
  }

  return { boundary, evicted }
}
