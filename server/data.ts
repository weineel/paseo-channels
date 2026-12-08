import { homedir } from 'node:os';
import { join } from 'node:path';
export const paseoHome = process.env.PASEO_HOME ?? join(homedir(), '.paseo');
export function dataDirectory(home: string) {
  return join(home, 'plugin-data', 'paseo-channel');
}
