import { deleteRecord, openV2Database, readRecord, writeRecord } from './db.ts';
import { V2_STORES, type PersistedPineScript } from './schema.ts';

export interface PineScriptsRepository {
  listScripts(): Promise<PersistedPineScript[]>;
  getScript(id: string): Promise<PersistedPineScript | null>;
  saveScript(script: PersistedPineScript): Promise<PersistedPineScript>;
  deleteScript(id: string): Promise<void>;
  toggleFavorite(id: string): Promise<PersistedPineScript | null>;
}

function cloneScript(script: PersistedPineScript): PersistedPineScript {
  return { ...script };
}

export class IndexedDBPineScriptsRepository implements PineScriptsRepository {
  private memCache = new Map<string, PersistedPineScript>();
  private loadedAll = false;

  async listScripts(): Promise<PersistedPineScript[]> {
    if (typeof indexedDB !== 'undefined' && !this.loadedAll) {
      try {
        const db = await openV2Database();
        const records = await new Promise<PersistedPineScript[]>((resolve, reject) => {
          const tx = db.transaction(V2_STORES.PINE_SCRIPTS, 'readonly');
          const store = tx.objectStore(V2_STORES.PINE_SCRIPTS);
          const req = store.getAll();
          let rows: PersistedPineScript[] = [];
          req.onsuccess = () => {
            rows = Array.isArray(req.result) ? (req.result as PersistedPineScript[]) : [];
          };
          tx.oncomplete = () => resolve(rows);
          tx.onerror = () => reject(tx.error ?? new Error('Failed listing Pine scripts.'));
          tx.onabort = () => reject(tx.error ?? new Error('Pine scripts read aborted.'));
        });
        this.memCache.clear();
        for (const rec of records) {
          if (rec && typeof rec.id === 'string') {
            this.memCache.set(rec.id, rec);
          }
        }
        this.loadedAll = true;
      } catch (err) {
        console.warn('[PineScriptsRepository] Failed reading IndexedDB:', err);
      }
    }
    return Array.from(this.memCache.values())
      .map(cloneScript)
      .sort((a, b) => Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite)) || b.updatedAt - a.updatedAt);
  }

  async getScript(id: string): Promise<PersistedPineScript | null> {
    if (!id) return null;
    if (this.memCache.has(id)) {
      return cloneScript(this.memCache.get(id)!);
    }
    if (typeof indexedDB !== 'undefined') {
      try {
        const rec = await readRecord<PersistedPineScript>(V2_STORES.PINE_SCRIPTS, id);
        if (rec) {
          this.memCache.set(id, rec);
          return cloneScript(rec);
        }
      } catch (err) {
        console.warn('[PineScriptsRepository] Failed reading script:', err);
      }
    }
    return null;
  }

  async saveScript(script: PersistedPineScript): Promise<PersistedPineScript> {
    const clean: PersistedPineScript = {
      ...script,
      name: (script.name || 'Untitled Indicator').trim() || 'Untitled Indicator',
      updatedAt: Date.now(),
      createdAt: script.createdAt || Date.now(),
    };
    this.memCache.set(clean.id, clean);
    if (typeof indexedDB !== 'undefined') {
      await writeRecord(V2_STORES.PINE_SCRIPTS, clean.id, clean);
    }
    return cloneScript(clean);
  }

  async deleteScript(id: string): Promise<void> {
    if (!id) return;
    this.memCache.delete(id);
    if (typeof indexedDB !== 'undefined') {
      await deleteRecord(V2_STORES.PINE_SCRIPTS, id);
    }
  }

  async toggleFavorite(id: string): Promise<PersistedPineScript | null> {
    const existing = await this.getScript(id);
    if (!existing) return null;
    return this.saveScript({
      ...existing,
      isFavorite: !existing.isFavorite,
    });
  }
}

export const pineScriptsRepository = new IndexedDBPineScriptsRepository();

export function createPineScriptId(): string {
  return `pine_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}
