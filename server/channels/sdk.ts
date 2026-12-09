import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import { PLUGIN_ID } from '../../shared/identity.ts';
import { paseoHome } from '../data.ts';

// The daemon forks its own plugin-process.js, then evaluates the compiled bundle.
// Resolve native SDKs relative to the installed source, including directory installs.
export function loadSdk<T>(name: string, home = paseoHome): T {
  const configFile = join(home, 'config.json');
  if (existsSync(configFile)) {
    const config = JSON.parse(readFileSync(configFile, 'utf8'));
    const source = config.plugins?.[PLUGIN_ID];
    if (source?.source === 'directory' && typeof source.path === 'string' && isAbsolute(source.path)) {
      return createRequire(join(source.path, 'package.json'))(name) as T;
    }
  }
  // Running the transport directly from a project test or local integration program.
  return createRequire(resolve(process.argv[1] || 'index.server.ts'))(name) as T;
}
