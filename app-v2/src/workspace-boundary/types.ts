import type { ThemeMode } from '@v2/theme/tokens';

export type WorkspaceId = 'vela';

export type WorkspaceAvailability = 'planned' | 'inactive' | 'ready';

export interface WorkspaceHostProps {
  onExitToHome: () => void;
  themeMode: ThemeMode;
}

export interface WorkspaceDescriptor {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  availability: WorkspaceAvailability;
  badgeLabel: string;
  isActive: boolean;
}
