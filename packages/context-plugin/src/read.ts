import type { ReadResult } from "@company/context/src/reads/service"
import { ReadService } from "@company/context/src/reads/service"
import type { Tokenizer } from "@company/context/src/tokens/tokenizer"
import { Schema } from "effect"
import type { SessionState } from "./state"

export interface ReadAfterInput {
  path: string
  offset?: number
  limit?: number
  force?: boolean
  content: string
  mtimeMs: number
  outline?: string
}

export interface ReadPolicyOptions {
  /** Cap the rendered page at MAX_RESULT_BYTES and annotate long files with an outline. */
  caps?: boolean
  /** Stub repeated pages from the cache; when off every read renders content again. */
  dedupe?: boolean
}

/** The part of the tool editor readTransform uses, so tests can pass a plain object. */
export interface ReadToolEditor {
  get(id: string): { input: unknown } | undefined
  update(id: string, update: (tool: { input: unknown }) => void): void
}

export function shouldHandleRead(event: {
  tool: string
  status: "completed" | "error"
  contentType: "text" | "directory" | "media" | "other"
}): boolean {
  return event.tool === "read" && event.status === "completed" && event.contentType === "text"
}

// The host's read tool never returns more than 50 KB of a text page, and our rendered
// replacement must not either: one huge line would otherwise flood the context.
export const MAX_RESULT_BYTES = 50 * 1024

export function applyReadPolicy(
  input: ReadAfterInput,
  state: SessionState,
  tokenizer: Tokenizer,
  options: ReadPolicyOptions = {},
): ReadResult {
  const result = new ReadService(state.cache).read({
    path: input.path,
    content: input.content,
    mtimeMs: input.mtimeMs,
    turn: state.turns.size + 1,
    from: input.offset,
    to: input.offset !== undefined && input.limit !== undefined ? input.offset + input.limit - 1 : undefined,
    force: input.force === true || options.dedupe === false,
    outline: input.outline,
  })
  if (options.caps === false) return result
  if (Buffer.byteLength(result.text) <= MAX_RESULT_BYTES) return result
  return { kind: result.kind, text: cap(result.text) }
}

function cap(text: string): string {
  const note = `⋮... [output capped at ${MAX_RESULT_BYTES / 1024} KB; re-read with offset/limit]`
  const budget = MAX_RESULT_BYTES - Buffer.byteLength(note) - 1
  const kept: string[] = []
  let bytes = 0
  for (const line of text.split("\n")) {
    const size = Buffer.byteLength(line) + 1
    if (bytes + size > budget) break
    kept.push(line)
    bytes += size
  }
  kept.push(note)
  return kept.join("\n")
}

/**
 * True when the local file holds the page the host returned, at the page's own offset.
 * Lines must match exactly: the host never puts an excerpt in `content`, and an empty
 * page only matches an empty file, so anything doubtful is rejected.
 */
export function matchesReadPage(page: { offset: number; content: string }, local: string): boolean {
  if (page.content === "") return local === ""
  const expected = page.content.split("\n")
  const actual = local.split(/\r?\n/)
  // A whole-file page keeps its final newline, so its split ends in a phantom empty line.
  if (expected.at(-1) === "" && actual.at(-1) === "") expected.pop()
  return expected.every((line, index) => {
    const localLine = actual[page.offset - 1 + index]
    if (localLine === undefined) return false
    const text = index === 0 ? localLine.replace(/^\uFEFF/, "") : localLine
    return text === line.replace(/\r$/, "")
  })
}

const isStruct = (schema: unknown): schema is Schema.Struct<Schema.Struct.Fields> =>
  Schema.isSchema(schema) && "fields" in schema

export function readTransform(editor: ReadToolEditor): void {
  const read = editor.get("read")
  if (!read || !isStruct(read.input)) return
  const fields = read.input.fields
  editor.update("read", (tool) => {
    tool.input = Schema.Struct({
      ...fields,
      force: Schema.optionalKey(Schema.Boolean).annotate({
        description: "Read the file again even if it was already read this session",
      }),
    })
  })
}
