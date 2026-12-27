export interface CapturedViewportState {
  ratio: number | null;
  rightOffset: number;
  barSpacing: number;
  chartWidth: number;
}

/**
 * Deterministic per-cell viewport anchoring state machine for timeframe switches.
 * Suppresses premature intermediate resets while a switch is in flight,
 * waits for both verified dataset application and actual chart layout readiness,
 * and fires the anchor restore at most once per winning switch epoch.
 */
export class ViewportSwitchAnchorController {
  private readonly activeSwitchEpoch = new Map<string, number>();
  private readonly datasetAppliedEpoch = new Map<string, number>();
  private readonly anchoredEpoch = new Map<string, number>();
  private readonly capturedViewportByCell = new Map<string, { epoch: number; viewport: CapturedViewportState }>();
  private readonly retainedAnchorByCell = new Map<
    string,
    { epoch: number; viewport: CapturedViewportState; authoritativeApplied: boolean }
  >();
  private nextEpoch = 0;

  beginSwitch(cellId: string, capturedViewport?: CapturedViewportState | null): number {
    const existingCaptured = this.activeSwitchEpoch.has(cellId)
      ? this.capturedViewportByCell.get(cellId)?.viewport ??
        this.retainedAnchorByCell.get(cellId)?.viewport ??
        null
      : null;
    const epoch = ++this.nextEpoch;
    this.activeSwitchEpoch.set(cellId, epoch);
    this.datasetAppliedEpoch.delete(cellId);
    this.anchoredEpoch.delete(cellId);
    const effectiveCaptured = capturedViewport ?? existingCaptured;
    if (effectiveCaptured) {
      this.capturedViewportByCell.set(cellId, { epoch, viewport: effectiveCaptured });
      this.retainedAnchorByCell.set(cellId, {
        epoch,
        viewport: effectiveCaptured,
        authoritativeApplied: false,
      });
    } else {
      this.capturedViewportByCell.delete(cellId);
      this.retainedAnchorByCell.delete(cellId);
    }
    return epoch;
  }

  getRetainedAnchor(
    cellId: string
  ): { epoch: number; viewport: CapturedViewportState; authoritativeApplied: boolean } | null {
    return this.retainedAnchorByCell.get(cellId) ?? null;
  }

  markAuthoritativeApplied(cellId: string, epoch?: number): void {
    const entry = this.retainedAnchorByCell.get(cellId);
    if (!entry) return;
    if (typeof epoch === 'number' && entry.epoch !== epoch) return;
    entry.authoritativeApplied = true;
  }

  getCapturedViewport(cellId: string, epoch: number): CapturedViewportState | null {
    if (this.activeSwitchEpoch.get(cellId) !== epoch) {
      return null;
    }
    const entry = this.capturedViewportByCell.get(cellId);
    return entry && entry.epoch === epoch ? entry.viewport : null;
  }

  isSwitching(cellId: string): boolean {
    if (cellId === 'active') {
      return this.activeSwitchEpoch.size > 0;
    }
    return this.activeSwitchEpoch.has(cellId);
  }

  getActiveEpoch(cellId: string): number | null {
    return this.activeSwitchEpoch.get(cellId) ?? null;
  }

  markDatasetApplied(cellId: string, epoch: number): boolean {
    if (this.activeSwitchEpoch.get(cellId) !== epoch) {
      return false;
    }
    this.datasetAppliedEpoch.set(cellId, epoch);
    return true;
  }

  tryCompleteAnchor(
    cellId: string,
    epoch: number,
    isLayoutReady: boolean,
    performReset: (captured: CapturedViewportState | null) => void
  ): 'anchored' | 'waiting' | 'stale' | 'already_anchored' {
    if (this.activeSwitchEpoch.get(cellId) !== epoch) {
      return 'stale';
    }
    if (this.anchoredEpoch.get(cellId) === epoch) {
      return 'already_anchored';
    }
    if (this.datasetAppliedEpoch.get(cellId) !== epoch || !isLayoutReady) {
      return 'waiting';
    }

    const capturedEntry = this.capturedViewportByCell.get(cellId);
    const captured = capturedEntry && capturedEntry.epoch === epoch ? capturedEntry.viewport : null;
    this.capturedViewportByCell.delete(cellId);
    this.anchoredEpoch.set(cellId, epoch);
    this.activeSwitchEpoch.delete(cellId);
    performReset(captured);
    return 'anchored';
  }

  cancelSwitch(cellId: string, epoch?: number): void {
    if (typeof epoch === 'number' && this.activeSwitchEpoch.get(cellId) !== epoch) {
      if (this.retainedAnchorByCell.get(cellId)?.epoch === epoch) {
        this.retainedAnchorByCell.delete(cellId);
      }
      return;
    }
    this.activeSwitchEpoch.delete(cellId);
    this.datasetAppliedEpoch.delete(cellId);
    this.capturedViewportByCell.delete(cellId);
    if (typeof epoch !== 'number' || this.retainedAnchorByCell.get(cellId)?.epoch === epoch) {
      this.retainedAnchorByCell.delete(cellId);
    }
  }

  clear(): void {
    this.activeSwitchEpoch.clear();
    this.datasetAppliedEpoch.clear();
    this.anchoredEpoch.clear();
    this.capturedViewportByCell.clear();
    this.retainedAnchorByCell.clear();
  }
}
