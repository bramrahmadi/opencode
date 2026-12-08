import type { ReadRange } from "@company/context/src/reads/policy"
import { MAX_READ_LINES, planRead } from "@company/context/src/reads/policy"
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
  /** Stub repeated pages from the cache; when off every read renders content again. */
  dedupe?: boolean
}

export interface ReadPolicyResult extends ReadResult {
  /** The line range the service recorded, when it rendered lines. */
  range?: ReadRange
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

const CAP_NOTE = `⋮... [output capped at ${MAX_RESULT_BYTES / 1024} KB; re-read with offset/limit]`

const splitLines = (content: string): string[] => {
  const lines = content.split(/\r?\n/)
  if (lines.at(-1) === "") lines.pop()
  return lines
}

/** Mirrors ReadService's request planning so the page can be narrowed before it is recorded. */
function requestedRange(from: number | undefined, to: number | undefined): ReadRange | undefined {
  if (from !== undefined && to !== undefined) return { from, to }
  if (from !== undefined) return { from, to: from + MAX_READ_LINES - 1 }
  if (to !== undefined) return { from: Math.max(1, to - MAX_READ_LINES + 1), to }
  return undefined
}

/**
 * Walks the page from its start until the rendered text would pass the byte cap, so the
 * service records only lines the model is actually shown.
 */
function fitTo(input: { path: string; lines: readonly string[]; from: number; to: number }): number {
  const budget = MAX_RESULT_BYTES - Buffer.byteLength(CAP_NOTE) - 1
  let fitted = input.from - 1
  let bytes = 0
  for (let line = input.from; line <= input.to; line++) {
    const header = `${input.path} (lines ${input.from}-${line}):\n`
    const elisions = (input.from > 1 ? "⋮...\n" : "") + (line < input.lines.length ? "⋮...\n" : "")
    const rendered = `${line}| ${input.lines[line - 1] ?? ""}\n`
    if (Buffer.byteLength(header + elisions) + bytes + Buffer.byteLength(rendered) > budget) break
    bytes += Buffer.byteLength(rendered)
    fitted = line
  }
  return fitted
}

/** Replaces the service's plain elision marker with the note explaining the byte cap. */
const withCapNote = (text: string): string =>
  text.endsWith("\n⋮...") ? `${text.slice(0, -"\n⋮...".length)}\n${CAP_NOTE}` : `${text}\n${CAP_NOTE}`

export function applyReadPolicy(
  input: ReadAfterInput,
  state: SessionState,
  tokenizer: Tokenizer,
  options: ReadPolicyOptions = {},
): ReadPolicyResult {
  const service = new ReadService(state.cache)
  const lines = splitLines(input.content)
  // `limit` alone starts at the first line, per the host's page semantics.
  const from = input.offset ?? (input.limit === undefined ? undefined : 1)
  const to = input.limit === undefined ? undefined : (input.offset ?? 1) + input.limit - 1
  const decision = planRead(lines.length, requestedRange(from, to))
  const fallback = decision.kind === "range" ? undefined : planRead(lines.length, { from: 1, to: MAX_READ_LINES })
  const planned =
    decision.kind === "range"
      ? decision.range
      : input.outline === undefined && fallback?.kind === "range"
        ? fallback.range
        : undefined

  let range = planned
  let readFrom = from
  let readTo = to
  let narrowed = false
  if (range !== undefined) {
    const fitted = fitTo({ path: input.path, lines, from: range.from, to: range.to })
    if (fitted >= range.from && fitted < range.to) {
      readFrom = range.from
      readTo = fitted
      range = { from: range.from, to: fitted }
      narrowed = true
    }
  }

  const read = (retry: boolean): ReadResult =>
    service.read({
      path: input.path,
      content: input.content,
      mtimeMs: input.mtimeMs,
      turn: state.turns.size + 1,
      from: readFrom,
      to: readTo,
      force: retry || input.force === true || options.dedupe === false,
      outline: input.outline,
    })

  let result = read(false)
  // A stale page is never a dead end: read it once more as if the model had passed force.
  if (result.kind === "stale") result = read(true)

  const text = narrowed ? withCapNote(result.text) : result.text
  return {
    ...result,
    text: Buffer.byteLength(text) <= MAX_RESULT_BYTES ? text : cap(text),
    ...(range ? { range } : {}),
  }
}

function cap(text: string): string {
  const budget = MAX_RESULT_BYTES - Buffer.byteLength(CAP_NOTE) - 1
  const kept: string[] = []
  let bytes = 0
  for (const line of text.split("\n")) {
    const size = Buffer.byteLength(line) + 1
    if (bytes + size > budget) break
    kept.push(line)
    bytes += size
  }
  kept.push(CAP_NOTE)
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
