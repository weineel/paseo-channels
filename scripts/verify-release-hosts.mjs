import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const [expectedVersion] = process.argv.slice(2);
if (expectedVersion) {
  assert.equal(execFileSync('paseo', ['--version'], { encoding: 'utf8' }).trim(), expectedVersion);
  execFileSync(process.execPath, [
    '--experimental-transform-types', '--test',
    '--test-name-pattern=^独立 daemon|^真实 Paseo 处理独立话题',
    'tests/paseo-host.integration.test.ts', 'tests/feishu-history-host.integration.test.ts',
  ], {
    stdio: 'inherit',
    env: { ...process.env, PASEO_CHANNEL_TEST_CLI: 'paseo' },
  });
} else {
  const manifest = JSON.parse(readFileSync(new URL('../paseo-plugin.json', import.meta.url), 'utf8'));
  const minimum = /^>=(\d+\.\d+\.\d+)$/.exec(manifest.requirements.paseo)?.[1];
  assert.ok(minimum, 'The release check needs a minimum Paseo version in the plugin manifest.');
  const latest = execFileSync('npm', ['view', '@getpaseo/cli@latest', 'version'], { encoding: 'utf8' }).trim();
  assert.match(latest, /^\d+\.\d+\.\d+$/);
  for (const version of new Set([minimum, latest])) {
    console.log(`Validating the release against Paseo ${version}`);
    execFileSync('npm', [
      'exec', '--yes', `--package=@getpaseo/cli@${version}`, '--',
      process.execPath, fileURLToPath(import.meta.url), version,
    ], { stdio: 'inherit' });
  }
}
