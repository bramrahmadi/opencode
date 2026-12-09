# Context plugin

Keeps long OpenCode sessions inside the model's context window. On every request it
measures the conversation with the Qwen tokenizer, evicts the oldest tool output first,
and injects a repo map, the session plan, and a re-orientation summary after compaction.
Alongside that it caps and dedupes `read` output, formats `grep` output, invalidates cached reads after edits, and registers
symbol tools so the model can navigate code without reading whole files.

## Configure

```jsonc
{
  "plugins": [
    {
      "package": "@company/context-plugin",
      "options": {
        "root": "/path/to/project",
        "mapBudgetTokens": 1500,
      },
    },
  ],
}
```

| Option                      | Default            | What it does                                                                                                                     |
| --------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `root`                      | `process.cwd()`    | Project root for the repo map, its cache and `.context/PLAN.md`. Tools and read paths resolve against the session's working directory instead. |
| `tokenizerDir`              | `QWEN_TOKENIZER_DIR` | Directory holding the Qwen `tokenizer.json`. Setup fails when neither is set: counts are never estimated.                       |
| `readCaps`                  | `true`             | Cap read output and annotate long files with an outline. When off the read wrapper is bypassed entirely: the host page is returned untouched and `dedupe` does not apply. |
| `dedupe`                    | `true`             | Return a short stub when the same page is read twice; `read`'s `force` field reads it again. Only applies when `readCaps` is on. |
| `repoMap`                   | `true`             | Build and inject a compact map of the repository's symbols.                                                                      |
| `plan`                      | `true`             | Read, seed and inject `.context/PLAN.md`; when off the file is untouched.                                                         |
| `eviction`                  | `true`             | Evict the oldest tool results when the request nears the window boundary.                                                        |
| `reorientation`             | `true`             | Re-state the task and touched files after compaction.                                                                            |
| `boundaryFraction`          | `0.85`             | Share of the usable window at which eviction starts, in `(0, 1]`.                                                                |
| `keepLastFiles`             | `5`                | Most recent read files kept regardless of age.                                                                                   |
| `keepLastTurns`             | `10`               | Most recent turns kept regardless of age.                                                                                        |
| `mapBudgetTokens`           | `1500`             | Token budget for the injected repo map.                                                                                          |
| `orientationBudgetTokens`   | `4000`             | Reserved, not yet honored: re-orientation uses the library's fixed budget.                                                        |

## Requirements

- **`QWEN_TOKENIZER_DIR`**: a directory containing the Qwen `tokenizer.json` (or set
  `tokenizerDir` per plugin). The plugin fails to start rather than approximate counts.
- **`rg`** (ripgrep) on `PATH`: `find_references` searches with it. `find_symbol`
  searches git-tracked files, so the project must be a git checkout.
- **A sibling FullStack checkout**: `@company/context` is a `file:../../../FullStack`
  dependency, so the FullStack checkout must sit next to the opencode checkout
  (`Projects/opencode` and `Projects/FullStack`). Installs cannot resolve otherwise.

## Tools

- `outline`: list the symbols defined in a file.
- `find_symbol`: locate a symbol's definition across git-tracked files.
- `find_references`: locate an identifier's uses, excluding comments and strings.
- `read` gains a `force` field that bypasses dedupe.

## `.context/`

- `.context/PLAN.md` is read on every request. When it does not exist it is seeded from
  the first user message and written back, so the plan survives compaction and restarts.
- `.context/repo-map.json` caches the repo map between sessions.
