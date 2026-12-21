// Update check. Installed apps (desktop, Android, iOS) compare their version with
// the latest GitHub release. The web app compares itself with the version.json
// deployed next to it, so a new deploy is picked up with a reload.
import { createStore, useStore, settings } from '../state/app';
import { platformName } from './platform';

export const REPO = 'tkefauver/koop';
const CHECK_EVERY = 6 * 60 * 60 * 1000;
const DISMISSED_KEY = 'koop:update-dismissed';

export interface UpdateInfo {
  version: string;
  /** reload: the web app was redeployed. download: a newer installer exists. */
  kind: 'reload' | 'download';
  url: string;
  /** Build time of the deploy, for reload updates. */
  built?: string;
}

export const update = createStore<{ info: UpdateInfo | null }>({ info: null });
export const useUpdate = () => useStore(update, (u) => u.info);

/** -1, 0 or 1, comparing "1.2.3" style versions (a leading "v" is ignored). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.replace(/^v/, '').split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? 1 : -1;
  return 0;
}

interface Release { tag_name: string; html_url: string; draft?: boolean; prerelease?: boolean; assets?: { name: string; browser_download_url: string }[] }

/** The best download for this platform: the APK on Android, otherwise the release page. */
export function pickDownload(rel: Release, platform: string): string {
  if (platform === 'android') {
    const apk = rel.assets?.find((a) => a.name.endsWith('.apk'));
    if (apk) return apk.browser_download_url;
  }
  return rel.html_url;
}

async function checkRelease(platform: string): Promise<UpdateInfo | null> {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
  if (!res.ok) return null;
  const rel = (await res.json()) as Release;
  if (!rel?.tag_name || rel.draft || rel.prerelease) return null;
  if (compareVersions(rel.tag_name, __KOOP_VERSION__) <= 0) return null;
  return { version: rel.tag_name.replace(/^v/, ''), kind: 'download', url: pickDownload(rel, platform) };
}

async function checkDeploy(): Promise<UpdateInfo | null> {
  const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const v = (await res.json()) as { version?: string; commit?: string; built?: string };
  if (!v?.built || v.built === __KOOP_BUILT__) return null;
  // Only newer deploys: an older copy (e.g. a stale cache) never asks to reload.
  if (v.version && compareVersions(v.version, __KOOP_VERSION__) < 0) return null;
  if (v.built < __KOOP_BUILT__) return null;
  return { version: v.version ?? __KOOP_VERSION__, kind: 'reload', url: location.href, built: v.built };
}

export async function checkForUpdate(): Promise<UpdateInfo | null> {
  const platform = platformName();
  try {
    const found = platform === 'web' ? await checkDeploy() : await checkRelease(platform);
    if (found && localStorage.getItem(DISMISSED_KEY) !== keyOf(found)) update.set({ info: found });
    return found;
  } catch {
    return null; // offline, rate limited or blocked: try again later
  }
}

const keyOf = (u: UpdateInfo) => `${u.kind}:${u.version}:${u.built ?? ''}`;

export function dismissUpdate() {
  const u = update.get().info;
  if (u) localStorage.setItem(DISMISSED_KEY, keyOf(u));
  update.set({ info: null });
}

let started = false;
let last = 0;
/** Check shortly after launch, then every 6 hours and when the app comes back after that long. */
export function startUpdateChecks() {
  if (started || import.meta.env.DEV) return;
  started = true;
  const run = () => {
    if (!settings.get().checkUpdates) return;
    last = Date.now();
    void checkForUpdate();
  };
  setTimeout(run, 5000);
  setInterval(run, CHECK_EVERY);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - last > CHECK_EVERY) run();
  });
}
