import { useEffect, useState } from 'react';

function readCssVar(scopeEl, name, fallback) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return fallback;
  const el = scopeEl || document.querySelector('.fx-journal-root') || document.documentElement;
  const val = getComputedStyle(el).getPropertyValue(name).trim();
  return val || fallback;
}

export function getJournalChartTheme() {
  const scope = typeof document !== 'undefined' ? document.querySelector('.fx-journal-root') : null;
  const isDark =
    typeof document !== 'undefined' &&
    (document.documentElement.dataset.effectiveTheme === 'dark' ||
      document.documentElement.dataset.effectiveTheme === 'amoled');

  return {
    bgApp: readCssVar(scope, '--j-bg', isDark ? '#13121B' : '#F5F2FF'),
    bgSurface: readCssVar(scope, '--j-surface', isDark ? '#1B1B24' : '#FFFFFF'),
    bgElevated: readCssVar(scope, '--j-surface-container', isDark ? '#2A2933' : '#F0ECF9'),
    borderDefault: readCssVar(scope, '--j-border-strong', isDark ? '#464555' : '#C7C4D8'),
    borderSubdued: isDark ? 'rgba(70, 69, 85, 0.45)' : 'rgba(199, 196, 216, 0.55)',
    textPrimary: readCssVar(scope, '--j-on-surface', isDark ? '#E4E1EE' : '#1B1B24'),
    textSecondary: readCssVar(scope, '--j-on-surface-variant', isDark ? '#C7C4D8' : '#464555'),
    textMuted: readCssVar(scope, '--j-outline', isDark ? '#918FA1' : '#777587'),
    accent: readCssVar(scope, '--j-primary', isDark ? '#4F46E5' : '#3525CD'),
    win: readCssVar(scope, '--j-profit', isDark ? '#34D399' : '#10B981'),
    loss: readCssVar(scope, '--j-loss', isDark ? '#F87171' : '#F43F5E'),
    warning: readCssVar(scope, '--j-tertiary', isDark ? '#FFB695' : '#7E3000'),
  };
}

export function useJournalChartTheme() {
  const [theme, setTheme] = useState(getJournalChartTheme);

  useEffect(() => {
    setTheme(getJournalChartTheme());
    if (typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => {
      setTheme(getJournalChartTheme());
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class', 'data-theme', 'data-effective-theme'],
    });
    return () => obs.disconnect();
  }, []);

  return theme;
}
