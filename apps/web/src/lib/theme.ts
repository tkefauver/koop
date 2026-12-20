import { useEffect, useSyncExternalStore } from 'react';
import { settings, useStore } from '../state/app';

const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const subscribeMq = (cb: () => void) => {
  mq?.addEventListener('change', cb);
  return () => mq?.removeEventListener('change', cb);
};

export function useDark(): boolean {
  const theme = useStore(settings, (s) => s.theme);
  const systemDark = useSyncExternalStore(subscribeMq, () => !!mq?.matches);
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
