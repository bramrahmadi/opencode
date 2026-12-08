import { expect, test } from "bun:test"
import { formatGrepResult, toGrepMatches } from "../src/grep"

const matches = [
  { entry: { path: "a.ts" }, line: 3, text: "foo" },
  { entry: { path: "b.ts" }, line: 7, text: "bar" },
  { entry: { path: "a.ts" }, line: 9, text: "baz" },
]

test("host grep matches map to file, line and text", () => {
  expect(toGrepMatches(matches)).toEqual([
    { file: "a.ts", line: 3, text: "foo" },
    { file: "b.ts", line: 7, text: "bar" },
    { file: "a.ts", line: 9, text: "baz" },
  ])
})

test("formatted grep output groups by file", () => {
  expect(formatGrepResult(matches)).toBe("a.ts\n  3| foo\n  9| baz\nb.ts\n  7| bar")
  expect(formatGrepResult([])).toBe("no matches")
})
