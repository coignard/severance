import { HTTPError } from '../types/HTTPError.std.ts';

export const SERVERLESS = true as boolean;

export function createServerlessError(): HTTPError {
  return new HTTPError('Severance does not connect to Signal servers', {
    code: 0,
    headers: {},
  });
}
