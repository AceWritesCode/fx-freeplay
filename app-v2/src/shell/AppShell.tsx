import React from 'react';
import { AboutPage } from '@v2/features/about/AboutPage';
import { ChartingWorkspacePage } from '@v2/features/charting-workspace/ChartingWorkspacePage';
import { HelpPage } from '@v2/features/help/HelpPage';
import { HomePage } from '@v2/features/home/HomePage';
import { WhatsNewModal } from '@v2/features/home/WhatsNewModal';
import { SettingsPage } from '@v2/features/settings/SettingsPage';
import { TradeJournalPage } from '@v2/features/trade-journal/TradeJournalPage';
import { UpdatesPage } from '@v2/features/updates/UpdatesPage';
import { AppProvider } from './AppContext';
import { useAppContext } from './useAppContext';
import { SplashScreen } from './components/SplashScreen';
import { TitleBar } from './components/TitleBar';
import { ShutdownOverlay } from './components/ShutdownOverlay';

const ShellRouter: React.FC = () => {
  const { currentView, showWhatsNew, completeSplash, navigate } = useAppContext();

  const renderContent = () => {
    switch (currentView) {
      case 'splash':
        return <SplashScreen onComplete={completeSplash} />;
      case 'charts':
        return <ChartingWorkspacePage onNavigateHome={() => navigate('home')} />;
      case 'journal':
        return <TradeJournalPage />;
      case 'settings':
        return <SettingsPage />;
      case 'updates':
        return <UpdatesPage />;
      case 'about':
        return <AboutPage />;
      case 'help':
        return <HelpPage />;
      case 'home':
      default:
        return <HomePage />;
    }
  };

  return (
    <div className="h-full w-full flex flex-col overflow-hidden bg-app-bg">
      <TitleBar />
      <div className="flex-1 w-full min-h-0 relative overflow-hidden">
        {renderContent()}
      </div>
      {currentView !== 'splash' && showWhatsNew && <WhatsNewModal />}
    </div>
  );
};

export const AppShell: React.FC = () => {
  return (
    <AppProvider>
      <ShellRouter />
      <ShutdownOverlay />
    </AppProvider>
  );
};
