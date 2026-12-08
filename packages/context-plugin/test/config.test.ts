import { expect, test } from "bun:test"
import { parseConfig, DEFAULT_CONFIG } from "../src/config"

test("defaults when no options are given", () => {
  expect(parseConfig({}, {})).toEqual(DEFAULT_CONFIG)
})

test("overrides are applied and the env fills the tokenizer dir", () => {
  const config = parseConfig(
    { readCaps: false, keepLastFiles: 3, tokenizerDir: undefined },
    { QWEN_TOKENIZER_DIR: "/tok" },
  )
  expect(config.readCaps).toBe(false)
  expect(config.keepLastFiles).toBe(3)
  expect(config.tokenizerDir).toBe("/tok")
})

test("an invalid value names its key", () => {
  expect(() => parseConfig({ keepLastFiles: -1 }, {})).toThrow(/keepLastFiles/)
  expect(() => parseConfig({ readCaps: "yes" as never }, {})).toThrow(/readCaps/)
})

test("counts must be integers and the tokenizer dir non-empty", () => {
  expect(() => parseConfig({ keepLastFiles: 1.5 }, {})).toThrow(/keepLastFiles/)
  expect(() => parseConfig({ keepLastTurns: 2.5 }, {})).toThrow(/keepLastTurns/)
  expect(() => parseConfig({ mapBudgetTokens: 0.5 }, {})).toThrow(/mapBudgetTokens/)
  expect(() => parseConfig({ tokenizerDir: "" }, {})).toThrow(/tokenizerDir/)
})
