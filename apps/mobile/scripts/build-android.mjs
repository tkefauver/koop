// Local Android build signed with the permanent release key (~/.koop-signing),
// so it installs over GitHub releases and they install over it.
// Usage: npm run build:android  [KOOP_SIGNING_DIR=/path/to/dir]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dir = process.env.KOOP_SIGNING_DIR || join(homedir(), '.koop-signing');
const store = join(dir, 'koop-release.jks');
const args = ['assembleDebug'];
if (existsSync(store)) {
  const pw = readFileSync(join(dir, 'password.txt'), 'utf8').trim();
  args.push(
    `-Pandroid.injected.signing.store.file=${store}`,
    `-Pandroid.injected.signing.store.password=${pw}`,
    '-Pandroid.injected.signing.key.alias=koop',
    `-Pandroid.injected.signing.key.password=${pw}`,
  );
} else {
  console.warn(`No signing key in ${dir}: using the debug key. This APK won't install over release builds.`);
}
execFileSync(process.platform === 'win32' ? 'gradlew.bat' : './gradlew', args, { cwd: new URL('../android', import.meta.url), stdio: 'inherit', shell: process.platform === 'win32' });
console.log('APK: apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk');
