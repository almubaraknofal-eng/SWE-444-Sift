/**
 * Structured logs: one JSON object per line on stdout.
 *
 * Railway parses single-line JSON with a `message` and a `level` field and lets you filter on the
 * other keys (`@event:tick.skipped`). Everything goes to stdout, because Railway marks every
 * stderr line as an error whatever its level.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger that adds `fields` to every line it writes. */
  child(fields: LogFields): Logger;
}

/** Turns an unknown thrown value into something JSON.stringify keeps (Error fields are not enumerable). */
export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) {
    return { error: { name: error.name, message: error.message, stack: error.stack } };
  }
  return { error: { message: String(error) } };
}

export function createLogger(
  base: LogFields = {},
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  const emit = (level: LogLevel, message: string, fields?: LogFields) => {
    write(JSON.stringify({ level, message, time: new Date().toISOString(), ...base, ...fields }));
  };
  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    child: (fields) => createLogger({ ...base, ...fields }, write),
  };
}

/** For tests: a logger that keeps every line in memory. */
export function createMemoryLogger(): Logger & { lines: Array<LogFields & { message: string }> } {
  const lines: Array<LogFields & { message: string }> = [];
  const logger = createLogger({}, (line) => lines.push(JSON.parse(line)));
  return Object.assign(logger, { lines });
}
