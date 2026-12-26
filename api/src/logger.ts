// Structured logging (6.6, #37): one JSON line per event on standard output, for the platform's log collector.
// Every line carries the request id, tenant id, and route, or the job and tenant, of the work it happened in (a
// context kept for the request or job, see withLogContext). What a line may hold:
// - Never a request body, a password, a token, an email address, member data, or health data. Name records by id.
// - An error only as its type, code, message, and stack: never the database's detail, which quotes the record.
import { AsyncLocalStorage } from 'node:async_hooks';
import pino, { type DestinationStream, type Logger } from 'pino';

/** Field names in snake case, as log queries use them. */
export interface LogContext {
  request_id?: string;
  tenant_id?: string;
  route?: string;
  job?: string;
}

const context = new AsyncLocalStorage<LogContext>();

/** Runs `work` with these fields on every line it logs, added to those of the work around it. */
export function withLogContext<T>(fields: LogContext, work: () => T): T {
  return context.run({ ...context.getStore(), ...fields }, work);
}

/** Adds a field to the current request's or job's lines from here on, such as its tenant once it is known. */
export function setLogField(name: keyof LogContext, value: string): void {
  const store = context.getStore();
  if (store) store[name] = value;
}

/** Fields that never reach a line, wherever a caller put them. */
export const REDACTED_PATHS = [
  'body', '*.body', 'password', '*.password', 'passwordHash', '*.passwordHash', 'token', '*.token', 'csrfToken', '*.csrfToken',
  'email', '*.email', 'headers.cookie', '*.headers.cookie', 'headers.authorization', '*.headers.authorization'
];

/** The parts of an error that are safe to keep. */
export function errorFields(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { type: typeof error };
  const { code } = error as { code?: unknown };
  return { type: error.name, ...(typeof code === 'string' ? { code } : {}), message: error.message, stack: error.stack };
}

export function createLogger(destination?: DestinationStream): Logger {
  return pino({
    level: process.env.LOG_LEVEL?.trim() || 'info',
    base: { service: 'gym-studio-api' },
    timestamp: pino.stdTimeFunctions.isoTime,
    mixin: () => ({ ...context.getStore() }),
    redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
    serializers: { err: errorFields }
  }, destination);
}

let root = createLogger();

/** Sends the lines to another stream: tests read them there. */
export function setLogDestination(destination?: DestinationStream): void {
  root = createLogger(destination);
}

type Fields = Record<string, unknown>;

export const log = {
  info(message: string, fields: Fields = {}): void { root.info(fields, message); },
  warn(message: string, fields: Fields = {}): void { root.warn(fields, message); },
  error(message: string, error?: unknown, fields: Fields = {}): void {
    root.error(error === undefined ? fields : { ...fields, err: error }, message);
  }
};
