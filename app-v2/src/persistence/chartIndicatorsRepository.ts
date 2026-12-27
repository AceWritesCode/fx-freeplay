import { deleteRecord, readRecord, writeRecord } from './db.ts';
import {
  V2_STORES,
  type PersistedChartIndicator,
  type PersistedChartIndicatorsRecord,
} from './schema.ts';

function cloneItems(items: readonly PersistedChartIndicator[]): PersistedChartIndicator[] {
  return JSON.parse(JSON.stringify(items)) as PersistedChartIndicator[];
}

export class ChartIndicatorsRepository {
  private memCache = new Map<string, PersistedChartIndicator[]>();
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  async getChartIndicators(chartKey: string): Promise<PersistedChartIndicator[]> {
    const key = (chartKey || '').trim();
    if (!key) return [];
    if (this.memCache.has(key)) {
      return cloneItems(this.memCache.get(key)!);
    }
    if (typeof indexedDB !== 'undefined') {
      try {
        const rec = await readRecord<PersistedChartIndicatorsRecord>(
          V2_STORES.CHART_INDICATORS,
          key
        );
        if (rec && Array.isArray(rec.items)) {
          this.memCache.set(key, rec.items);
          return cloneItems(rec.items);
        }
      } catch (err) {
        console.warn('[ChartIndicatorsRepository] Failed reading indicators:', err);
      }
    }
    return [];
  }

  saveChartIndicators(chartKey: string, items: readonly PersistedChartIndicator[]): void {
    const key = (chartKey || '').trim();
    if (!key) return;
    const cloned = cloneItems(items);
    this.memCache.set(key, cloned);

    const existingTimer = this.debounceTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      void this.saveChartIndicatorsImmediate(key, cloned);
    }, 200);
    this.debounceTimers.set(key, timer);
  }

  async saveChartIndicatorsImmediate(
    chartKey: string,
    items: readonly PersistedChartIndicator[]
  ): Promise<void> {
    const key = (chartKey || '').trim();
    if (!key) return;
    const cloned = cloneItems(items);
    this.memCache.set(key, cloned);
    if (typeof indexedDB === 'undefined') return;
    const record: PersistedChartIndicatorsRecord = {
      version: 1,
      chartKey: key,
      items: cloned,
      updatedAt: Date.now(),
    };
    try {
      await writeRecord(V2_STORES.CHART_INDICATORS, key, record);
    } catch (err) {
      console.warn('[ChartIndicatorsRepository] Failed saving indicators:', err);
    }
  }

  async deleteChartIndicators(chartKey: string): Promise<void> {
    const key = (chartKey || '').trim();
    if (!key) return;
    this.memCache.delete(key);
    const existingTimer = this.debounceTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.debounceTimers.delete(key);
    }
    if (typeof indexedDB !== 'undefined') {
      await deleteRecord(V2_STORES.CHART_INDICATORS, key);
    }
  }
}

export const chartIndicatorsRepository = new ChartIndicatorsRepository();
