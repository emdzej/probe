/**
 * Apply a `WebLoggerConfig` (from the persisted Settings) onto the
 * bimmerz-logger central config. Used at boot (in `main.ts`) and
 * whenever the user changes Settings.
 *
 * Filters out non-level values defensively — Settings UI uses
 * `<select>` so it shouldn't happen, but a corrupted localStorage
 * entry shouldn't crash boot.
 */

import { bufferSink, configureLogger, consoleSink, type LogLevel, type Sink } from "@emdzej/probe-logger";
import type { WebLoggerConfig } from "./config";

const VALID_LEVELS = new Set<LogLevel>([
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
  "silent",
]);

function sanitizeLevel(value: unknown): LogLevel | undefined {
  return typeof value === "string" && VALID_LEVELS.has(value as LogLevel)
    ? (value as LogLevel)
    : undefined;
}

function sanitizeCategories(
  raw: WebLoggerConfig["categories"],
): Record<string, LogLevel> | undefined {
  if (!raw) return undefined;
  const out: Record<string, LogLevel> = {};
  for (const [key, value] of Object.entries(raw)) {
    const trimmedKey = key.trim();
    if (!trimmedKey) continue;
    const level = sanitizeLevel(value);
    if (level) out[trimmedKey] = level;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The last few hundred log lines, kept in memory for the Support button's optional "attach the log". */
export const recentLog = bufferSink({ capacity: 400 });
const console_ = consoleSink();
const both: Sink = {
  write(record) {
    console_.write(record);
    recentLog.write(record);
  },
};

export function applyLoggerConfig(logging?: WebLoggerConfig): void {
  configureLogger({
    level: sanitizeLevel(logging?.level) ?? "info",
    categories: sanitizeCategories(logging?.categories) ?? {},
    // The console as before, plus the in-memory ring Support can attach (only if the user ticks it).
    sink: both,
  });
}
