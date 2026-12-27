import type { WorkspaceDescriptor } from './types';

/**
 * Declarative registry of planned application workspaces.
 *
 * Architectural boundary rule (Layer 5):
 * The Application Shell and Infrastructure query only metadata from this boundary.
 * Vela is the only planned charting workspace and remains strictly unmounted/inactive in V2 Phase 1.
 */
export const WORKSPACE_REGISTRY: readonly WorkspaceDescriptor[] = [
  {
    id: 'vela',
    name: 'Live Charts',
    subtitle: 'Vela WebGL2 Engine & Replay',
    description:
      'High-performance WebGL2 trading environment powered by LuxAlgo/Vela with multi-chart layouts, drawing tools, and bar replay.',
    availability: 'planned',
    badgeLabel: 'COMING SOON',
    isActive: false,
  },
] as const;

export function getPlannedWorkspace(id: string): WorkspaceDescriptor | undefined {
  return WORKSPACE_REGISTRY.find((w) => w.id === id);
}
