import { useEffect, useSyncExternalStore } from 'react';
import { settings, useStore } from '../state/app';

const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
// The Android app reports the OS night mode itself (window.__koopSystemDark + a
// 'koop:systemtheme' event), because its WebView doesn't reliably reflect it in
// prefers-color-scheme.
type W = Window & { __koopSystemDark?: boolean };
const subscribeMq = (cb: () => void) => {
  mq?.addEventListener('change', cb);
  window.addEventListener('koop:systemtheme', cb);
  return () => {
    mq?.removeEventListener('change', cb);
    window.removeEventListener('koop:systemtheme', cb);
  };
};
const systemDarkNow = () => (window as W).__koopSystemDark ?? !!mq?.matches;

export function useDark(): boolean {
  const theme = useStore(settings, (s) => s.theme);
  const systemDark = useSyncExternalStore(subscribeMq, systemDarkNow);
  return theme === 'dark' || (theme === 'system' && systemDark);
}

/** Applies the theme to <html>. */
export function useApplyTheme() {
  const dark = useDark();
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#202124' : '#ffffff'));
  }, [dark]);
}
