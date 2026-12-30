import React from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { useAppContext } from '@v2/shell/useAppContext';
import { Sidebar } from '@v2/shell/components/Sidebar';
import { UpdatesPanel } from './UpdatesPanel';

export const UpdatesPage: React.FC = () => {
  const { navigate } = useAppContext();

  return (
    <div className="flex h-full w-full bg-app-bg text-txt-primary select-none overflow-hidden font-sans">
      <Sidebar />

      <div className="flex flex-col flex-1 min-w-0 min-h-0">
        <header className="flex items-center justify-between px-8 py-4 border-b border-border-def bg-surface/80 backdrop-blur-md shrink-0">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => navigate('charts')}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface hover:bg-surface-hover border border-border-def text-xs font-semibold text-txt-secondary hover:text-txt-primary transition-all cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 text-accent" />
              <span>Charts</span>
            </button>
            <div className="h-4 w-px bg-border-def" />
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-accent" />
              <h1 className="text-xs font-bold uppercase tracking-wider text-txt-primary">
                Updates
              </h1>
            </div>
          </div>

          <span className="text-[11px] font-mono text-txt-muted">
            GITHUB RELEASES CHANNEL
          </span>
        </header>

        <main className="flex-1 overflow-y-auto p-10 max-w-3xl w-full">
          <UpdatesPanel />
        </main>
      </div>
    </div>
  );
};
