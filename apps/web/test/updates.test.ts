import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/state/app', () => ({ createStore: (s: object) => ({ get: () => s, set: () => {} }), useStore: () => null, settings: { get: () => ({ checkUpdates: true }) } }));
vi.mock('../src/lib/platform', () => ({ platformName: () => 'web' }));
const { compareVersions, pickDownload } = await import('../src/lib/updates');

describe('update checks', () => {
  it('compares versions numerically', () => {
    expect(compareVersions('v0.1.10', '0.1.9')).toBe(1);
    expect(compareVersions('0.2.0', 'v0.10.0')).toBe(-1);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.1.4', '0.1.3')).toBe(1);
  });
  it('picks the APK on Android and the release page elsewhere', () => {
    const rel = { tag_name: 'v0.1.4', html_url: 'https://github.com/x/releases/tag/v0.1.4', assets: [{ name: 'Koop-0.1.4-win-x64-setup.exe', browser_download_url: 'exe' }, { name: 'Koop-0.1.4-android.apk', browser_download_url: 'apk' }] };
    expect(pickDownload(rel, 'android')).toBe('apk');
    expect(pickDownload(rel, 'electron')).toBe(rel.html_url);
  });
});
