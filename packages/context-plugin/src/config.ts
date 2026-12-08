import type { PluginOptions } from "@opencode/plugin/options"

export interface PluginConfig {
  readCaps: boolean
  dedupe: boolean
  repoMap: boolean
  plan: boolean
  eviction: boolean
  reorientation: boolean
  boundaryFraction: number
  keepLastFiles: number
  keepLastTurns: number
  mapBudgetTokens: number
  orientationBudgetTokens: number
  root: string
  tokenizerDir?: string
}

export const DEFAULT_CONFIG: PluginConfig = {
  readCaps: true,
  dedupe: true,
  repoMap: true,
  plan: true,
  eviction: true,
  reorientation: true,
  boundaryFraction: 0.85,
  keepLastFiles: 5,
  keepLastTurns: 10,
  mapBudgetTokens: 1500,
  orientationBudgetTokens: 4000,
  root: process.cwd(),
}

export function parseConfig(
  options: PluginOptions,
  env: Record<string, string | undefined> = process.env,
): PluginConfig {
  const tokenizerDir = options.tokenizerDir ?? env.QWEN_TOKENIZER_DIR
  if (tokenizerDir !== undefined && (typeof tokenizerDir !== "string" || tokenizerDir === ""))
    throw new Error("tokenizerDir must be a non-empty string")
  return {
    readCaps: readBoolean(options, "readCaps", DEFAULT_CONFIG.readCaps),
    dedupe: readBoolean(options, "dedupe", DEFAULT_CONFIG.dedupe),
    repoMap: readBoolean(options, "repoMap", DEFAULT_CONFIG.repoMap),
    plan: readBoolean(options, "plan", DEFAULT_CONFIG.plan),
    eviction: readBoolean(options, "eviction", DEFAULT_CONFIG.eviction),
    reorientation: readBoolean(options, "reorientation", DEFAULT_CONFIG.reorientation),
    boundaryFraction: readFraction(options, "boundaryFraction", DEFAULT_CONFIG.boundaryFraction),
    keepLastFiles: readCount(options, "keepLastFiles", DEFAULT_CONFIG.keepLastFiles),
    keepLastTurns: readCount(options, "keepLastTurns", DEFAULT_CONFIG.keepLastTurns),
    mapBudgetTokens: readCount(options, "mapBudgetTokens", DEFAULT_CONFIG.mapBudgetTokens),
    orientationBudgetTokens: readPositive(options, "orientationBudgetTokens", DEFAULT_CONFIG.orientationBudgetTokens),
    root: readString(options, "root", DEFAULT_CONFIG.root),
    tokenizerDir,
  }
}

function readBoolean(options: PluginOptions, key: string, fallback: boolean) {
  const value = options[key]
  if (value === undefined) return fallback
  if (typeof value !== "boolean") throw new Error(`${key} must be a boolean`)
  return value
}

function readPositive(options: PluginOptions, key: string, fallback: number) {
  const value = options[key]
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    throw new Error(`${key} must be a positive number`)
  return value
}

function readCount(options: PluginOptions, key: string, fallback: number) {
  const value = readPositive(options, key, fallback)
  if (!Number.isInteger(value)) throw new Error(`${key} must be a positive integer`)
  return value
}

function readFraction(options: PluginOptions, key: string, fallback: number) {
  const value = options[key]
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1)
    throw new Error(`${key} must be a number in (0, 1]`)
  return value
}

function readString(options: PluginOptions, key: string, fallback: string) {
  const value = options[key]
  if (value === undefined) return fallback
  if (typeof value !== "string" || value === "") throw new Error(`${key} must be a non-empty string`)
  return value
}
