import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { AppShell } from './shell/AppShell';
import { GlobalTooltipOverlay } from './features/common/Tooltip';

window.addEventListener('error', (event) => {
  window.electronAPI?.logger?.error(
    'UncaughtRendererError',
    event.error?.stack ?? `${event.message} at ${event.filename}:${event.lineno}`
  );
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  window.electronAPI?.logger?.error(
    'UnhandledRendererRejection',
    reason instanceof Error ? reason.stack ?? reason.message : String(reason)
  );
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppShell />
    <GlobalTooltipOverlay />
  </StrictMode>
);
