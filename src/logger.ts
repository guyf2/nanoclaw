/**
 * Thin pino-compatible shim over log.ts.
 * oauth-token.ts imports `logger` expecting pino-style (data, msg) signatures.
 */
import { log } from './log.js';

type Data = Record<string, unknown>;

function adapt(dataOrMsg: Data | string, msg?: string): [string, Data?] {
  if (typeof dataOrMsg === 'string') return [dataOrMsg, undefined];
  return [msg ?? '', dataOrMsg];
}

export const logger = {
  debug: (dataOrMsg: Data | string, msg?: string) => {
    const [m, d] = adapt(dataOrMsg, msg);
    log.debug(m, d);
  },
  info: (dataOrMsg: Data | string, msg?: string) => {
    const [m, d] = adapt(dataOrMsg, msg);
    log.info(m, d);
  },
  warn: (dataOrMsg: Data | string, msg?: string) => {
    const [m, d] = adapt(dataOrMsg, msg);
    log.warn(m, d);
  },
  error: (dataOrMsg: Data | string, msg?: string) => {
    const [m, d] = adapt(dataOrMsg, msg);
    log.error(m, d);
  },
};
