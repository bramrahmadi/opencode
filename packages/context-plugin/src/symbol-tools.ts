import type { Reference, ReferenceOptions, SymbolHit } from "@company/context/src/discovery/tools"
import { findReferences, findSymbol, outline } from "@company/context/src/discovery/tools"
import { languageForPath, type SymbolExtractor } from "@company/context/src/discovery/symbols"
import { Tool } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

export interface SymbolToolDeps {
  root: string
  extractor: SymbolExtractor
}

export async function runOutline(root: string, path: string, extractor: SymbolExtractor): Promise<string> {
  const language = languageForPath(path)
  if (!language) return "no symbols"
  return outline(await readFile(resolve(root, path), "utf8"), language, extractor)
}

export function runFindSymbol(root: string, name: string, extractor: SymbolExtractor): Promise<SymbolHit[]> {
  return findSymbol(root, name, extractor)
}

export function runFindReferences(root: string, name: string, opts?: ReferenceOptions): Promise<Reference[]> {
  return findReferences(root, name, opts)
}

const OutlineInput = Schema.Struct({
  path: Schema.String.annotate({ description: "File to outline, relative to the project root." }),
})

const FindSymbolInput = Schema.Struct({
  name: Schema.String.annotate({ description: "Exact symbol name, for example a function or class name." }),
})

const FindReferencesInput = Schema.Struct({
  name: Schema.String.annotate({ description: "Exact identifier to search for." }),
  maxMatches: Schema.optionalKey(Schema.Int).annotate({ description: "Maximum number of references to return." }),
})

/** Runs a plain discovery function as a tool call, rendering its value as model content. */
function result<A>(run: () => Promise<A>, render: (value: A) => string): Effect.Effect<Tool.Result, Tool.Error> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) => new Tool.Error({ message: cause instanceof Error ? cause.message : String(cause), error: cause }),
  }).pipe(Effect.map((value) => ({ content: render(value) })))
}

const lines = (items: string[], empty: string): string => (items.length === 0 ? empty : items.join("\n"))

export function symbolToolInfos(deps: SymbolToolDeps): Tool.Info[] {
  return [
    {
      name: "outline",
      description: "List the functions, classes, methods, interfaces and types defined in a source file.",
      input: OutlineInput,
      options: { codemode: false },
      execute: (input: typeof OutlineInput.Type) =>
        result(
          () => runOutline(deps.root, input.path, deps.extractor),
          (text) => text,
        ),
    },
    {
      name: "find_symbol",
      description: "Find where a symbol is defined across the project's git-tracked source files.",
      input: FindSymbolInput,
      options: { codemode: false },
      execute: (input: typeof FindSymbolInput.Type) =>
        result(
          () => runFindSymbol(deps.root, input.name, deps.extractor),
          (hits) =>
            lines(
              hits.map((hit) => `${hit.path}:${hit.line} ${hit.kind}`),
              "no symbols found",
            ),
        ),
    },
    {
      name: "find_references",
      description: "Find references to an identifier across the project, excluding comments and strings.",
      input: FindReferencesInput,
      options: { codemode: false },
      execute: (input: typeof FindReferencesInput.Type) =>
        result(
          () =>
            runFindReferences(
              deps.root,
              input.name,
              input.maxMatches === undefined ? undefined : { maxMatches: input.maxMatches },
            ),
          (refs) =>
            lines(
              refs.map((ref) => `${ref.path}:${ref.line}: ${ref.text.trim()}`),
              "no references found",
            ),
        ),
    },
  ]
}
