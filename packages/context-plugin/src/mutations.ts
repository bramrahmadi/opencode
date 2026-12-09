import { Option, Schema } from "effect"
import { resolve } from "node:path"
import type { SessionState } from "./state"

export const MUTATION_TOOLS = ["edit", "write", "patch"] as const

const PathInput = Schema.Struct({ path: Schema.String })
const PatchInput = Schema.Struct({ patchText: Schema.String })

const decodePathInput = Schema.decodeUnknownOption(PathInput)
const decodePatchInput = Schema.decodeUnknownOption(PatchInput)

// Patch headers start a line outside hunks; hunk lines carry a space/+/- prefix, so content cannot match.
const PATCH_HEADER = /^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm

function patchPaths(patchText: string): string[] {
  return [...patchText.matchAll(PATCH_HEADER)].map((match) => (match[1] ?? match[2]).trim())
}

function mutationPaths(tool: string, input: unknown): string[] {
  if (tool === "edit" || tool === "write") {
    const decoded = Option.getOrUndefined(decodePathInput(input))
    return decoded ? [decoded.path] : []
  }
  if (tool === "patch") {
    const decoded = Option.getOrUndefined(decodePatchInput(input))
    return decoded ? patchPaths(decoded.patchText) : []
  }
  return []
}

/** The first path a mutation touches; patch may touch several, see invalidateAfterEdit. */
export function pathOfMutation(tool: string, input: unknown): string | undefined {
  return mutationPaths(tool, input)[0]
}

/**
 * Marks every cached read of the mutation's paths stale at `turn` and returns the first path.
 * `root` resolves relative tool paths to the absolute paths the read hook records.
 */
export function invalidateAfterEdit(
  state: SessionState,
  tool: string,
  input: unknown,
  turn: number,
  root?: string,
): string | undefined {
  const paths = mutationPaths(tool, input)
  for (const path of paths) state.cache.invalidate(root === undefined ? path : resolve(root, path), turn)
  return paths[0]
}
