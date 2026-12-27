import { openV2Database, readRecord, writeRecord, deleteRecord } from './db.ts';
import {
  V2_STORES,
  type PersistedDrawingsRecord,
} from './schema.ts';

export interface DrawingsRepository {
  initialize(): Promise<void>;
  getDrawings(symbol: string, slotIndex: number): Promise<unknown | null>;
  saveDrawings(symbol: string, slotIndex: number, document: unknown): Promise<void>;
  saveDrawingsImmediate(symbol: string, slotIndex: number, document: unknown): Promise<void>;
  deleteDrawings(symbol: string, slotIndex: number): Promise<void>;
  deleteDrawingsForSymbol(symbol: string): Promise<void>;
  clearAllDrawings(): Promise<void>;
  flush(): Promise<void>;
}

export function getDrawingsKey(symbol: string, slotIndex: number): string {
  const cleanSymbol = (symbol || '').trim().toUpperCase();
  const safeIndex = Number.isFinite(slotIndex) && slotIndex >= 0 ? slotIndex : 0;
  return `${cleanSymbol}::slot_${safeIndex}`;
}

export function isValidDrawingsDoc(doc: unknown): boolean {
  if (!doc || typeof doc !== 'object') return false;
  const d = doc as Record<string, unknown>;
  return Array.isArray(d.drawings);
}

const LOCAL_STORAGE_PREFIX = 'fx_v2_drawings_';

export class IndexedDBDrawingsRepository implements DrawingsRepository {
  private memCache: Map<string, unknown> = new Map();
  private pendingDebounceTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private pendingDocuments: Map<string, unknown> = new Map();
  private updateQueue: Promise<void> = Promise.resolve();
  private initialized = false;

  async initialize(): Promise<void> {
    if (this.initialized) return;
    try {
      if (typeof indexedDB !== 'undefined') {
        await openV2Database();
      }
      this.initialized = true;
    } catch (err) {
      console.warn('[DrawingsRepository] Database initialization deferred:', err);
    }
  }

  async getDrawings(symbol: string, slotIndex: number): Promise<unknown | null> {
    const key = getDrawingsKey(symbol, slotIndex);

    // 1. Check pending in-memory document first
    if (this.pendingDocuments.has(key)) {
      return this.pendingDocuments.get(key) ?? null;
    }

    // 2. Check memory cache
    if (this.memCache.has(key)) {
      return this.memCache.get(key) ?? null;
    }

    // 3. Read from IndexedDB and localStorage; prefer the newer updatedAt timestamp
    // so a synchronous localStorage flush on window close is never shadowed by a stale IDB record.
    let idbRecord: PersistedDrawingsRecord | null = null;
    if (typeof indexedDB !== 'undefined') {
      try {
        const record = await readRecord<PersistedDrawingsRecord>(V2_STORES.DRAWINGS, key);
        if (record && isValidDrawingsDoc(record.document)) {
          idbRecord = record;
        }
      } catch (err) {
        console.warn(`[DrawingsRepository] Failed to read from IndexedDB for "${key}":`, err);
      }
    }

    let lsRecord: PersistedDrawingsRecord | null = null;
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const stored = window.localStorage.getItem(LOCAL_STORAGE_PREFIX + key);
        if (stored) {
          const parsed = JSON.parse(stored) as PersistedDrawingsRecord;
          if (parsed && isValidDrawingsDoc(parsed.document)) {
            lsRecord = parsed;
          }
        }
      } catch {
        // Ignore localStorage parsing errors
      }
    }

    let winner: PersistedDrawingsRecord | null = null;
    if (idbRecord && lsRecord) {
      const idbTs = typeof idbRecord.updatedAt === 'number' ? idbRecord.updatedAt : 0;
      const lsTs = typeof lsRecord.updatedAt === 'number' ? lsRecord.updatedAt : 0;
      winner = lsTs > idbTs ? lsRecord : idbRecord;
    } else {
      winner = idbRecord ?? lsRecord;
    }

    if (winner) {
      this.memCache.set(key, winner.document);
      return winner.document;
    }

    return null;
  }

  async saveDrawings(symbol: string, slotIndex: number, document: unknown): Promise<void> {
    const key = getDrawingsKey(symbol, slotIndex);
    this.memCache.set(key, document);
    this.pendingDocuments.set(key, document);

    // Cancel existing debounce timer for this key if running
    const existingTimer = this.pendingDebounceTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingDebounceTimers.delete(key);
        this.saveDrawingsImmediate(symbol, slotIndex, document)
          .then(resolve)
          .catch(reject);
      }, 250);

      this.pendingDebounceTimers.set(key, timer);
    });
  }

  async saveDrawingsImmediate(symbol: string, slotIndex: number, document: unknown): Promise<void> {
    const key = getDrawingsKey(symbol, slotIndex);

    // Clear any pending debounce timer
    const existingTimer = this.pendingDebounceTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.pendingDebounceTimers.delete(key);
    }
    this.pendingDocuments.delete(key);
    this.memCache.set(key, document);

    const record: PersistedDrawingsRecord = {
      version: 1,
      symbol: (symbol || '').trim().toUpperCase(),
      slotIndex: Number.isFinite(slotIndex) ? slotIndex : 0,
      document,
      updatedAt: Date.now(),
    };

    // Synchronous localStorage backup
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(LOCAL_STORAGE_PREFIX + key, JSON.stringify(record));
      } catch {
        // Ignore quota errors
      }
    }

    const task = async () => {
      if (typeof indexedDB !== 'undefined') {
        try {
          await writeRecord(V2_STORES.DRAWINGS, key, record);
        } catch (err) {
          console.warn(`[DrawingsRepository] Failed to write to IndexedDB for "${key}":`, err);
        }
      }
    };

    const nextPromise = this.updateQueue.then(task, task);
    this.updateQueue = nextPromise.catch(() => {});
    return nextPromise;
  }

  async deleteDrawings(symbol: string, slotIndex: number): Promise<void> {
    const key = getDrawingsKey(symbol, slotIndex);
    this.memCache.delete(key);
    this.pendingDocuments.delete(key);

    const existingTimer = this.pendingDebounceTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.pendingDebounceTimers.delete(key);
    }

    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(LOCAL_STORAGE_PREFIX + key);
      } catch {
        // Ignore
      }
    }

    const task = async () => {
      if (typeof indexedDB !== 'undefined') {
        try {
          await deleteRecord(V2_STORES.DRAWINGS, key);
        } catch (err) {
          console.warn(`[DrawingsRepository] Failed to delete from IndexedDB for "${key}":`, err);
        }
      }
    };

    const nextPromise = this.updateQueue.then(task, task);
    this.updateQueue = nextPromise.catch(() => {});
    return nextPromise;
  }

  async deleteDrawingsForSymbol(symbol: string): Promise<void> {
    const cleanSymbol = (symbol || '').trim().toUpperCase();
    if (!cleanSymbol) return;
    const prefix = `${cleanSymbol}::slot_`;

    for (const key of Array.from(this.memCache.keys())) {
      if (key.startsWith(prefix)) {
        this.memCache.delete(key);
      }
    }
    for (const key of Array.from(this.pendingDocuments.keys())) {
      if (key.startsWith(prefix)) {
        this.pendingDocuments.delete(key);
      }
    }
    for (const [key, timer] of Array.from(this.pendingDebounceTimers.entries())) {
      if (key.startsWith(prefix)) {
        clearTimeout(timer);
        this.pendingDebounceTimers.delete(key);
      }
    }

    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const lsPrefix = LOCAL_STORAGE_PREFIX + prefix;
        const keysToRemove: string[] = [];
        for (let i = 0; i < window.localStorage.length; i++) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith(lsPrefix)) {
            keysToRemove.push(k);
          }
        }
        for (const k of keysToRemove) {
          window.localStorage.removeItem(k);
        }
      } catch {
        // Ignore
      }
    }

    const task = async () => {
      if (typeof indexedDB !== 'undefined') {
        try {
          const db = await openV2Database();
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(V2_STORES.DRAWINGS, 'readwrite');
            const store = tx.objectStore(V2_STORES.DRAWINGS);
            const req = store.getAllKeys();
            req.onsuccess = () => {
              const keys = req.result || [];
              for (const k of keys) {
                if (typeof k === 'string' && k.startsWith(prefix)) {
                  store.delete(k);
                }
              }
            };
            req.onerror = () => reject(req.error);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
        } catch (err) {
          console.warn(
            `[DrawingsRepository] Failed to delete drawings for symbol "${cleanSymbol}":`,
            err
          );
        }
      }
    };

    const nextPromise = this.updateQueue.then(task, task);
    this.updateQueue = nextPromise.catch(() => {});
    return nextPromise;
  }

  async clearAllDrawings(): Promise<void> {
    this.memCache.clear();
    this.pendingDocuments.clear();
    for (const timer of this.pendingDebounceTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingDebounceTimers.clear();

    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const keysToRemove: string[] = [];
        for (let i = 0; i < window.localStorage.length; i++) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith(LOCAL_STORAGE_PREFIX)) {
            keysToRemove.push(k);
          }
        }
        for (const k of keysToRemove) {
          window.localStorage.removeItem(k);
        }
      } catch {
        // Ignore
      }
    }

    const task = async () => {
      if (typeof indexedDB !== 'undefined') {
        try {
          const db = await openV2Database();
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(V2_STORES.DRAWINGS, 'readwrite');
            const store = tx.objectStore(V2_STORES.DRAWINGS);
            store.clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
        } catch (err) {
          console.warn('[DrawingsRepository] Failed to clear drawings store:', err);
        }
      }
    };

    const nextPromise = this.updateQueue.then(task, task);
    this.updateQueue = nextPromise.catch(() => {});
    return nextPromise;
  }

  async flush(): Promise<void> {
    const entries = Array.from(this.pendingDocuments.entries());
    for (const [key, doc] of entries) {
      const parts = key.split('::slot_');
      const symbol = parts[0] || '';
      const slotIndex = parseInt(parts[1] || '0', 10);
      await this.saveDrawingsImmediate(symbol, slotIndex, doc);
    }
    await this.updateQueue;
  }
}

export const drawingsRepository: DrawingsRepository = new IndexedDBDrawingsRepository();
