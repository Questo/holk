import { type Config, LOG_LEVELS, type LogLevel } from "./config.js";

export type Logger = Record<LogLevel, (msg: string) => void>;

export function createLogger(
  level: LogLevel,
  write: (line: string) => void = (l) => process.stderr.write(`${l}\n`),
): Logger {
  const max = LOG_LEVELS.indexOf(level);
  return Object.fromEntries(
    LOG_LEVELS.map((l, i) => [
      l,
      (msg: string) => i <= max && write(`${l} ${msg}`),
    ]),
  ) as Logger;
}

// Only named keys: a config value never reaches the log by accident.
export function configSummary(c: Config): string {
  return `port=${c.port} logLevel=${c.logLevel}`;
}
