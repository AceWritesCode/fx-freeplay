/**
 * IndexedDB-backed binary media store for custom chart canvas backgrounds
 * (images, GIFs, and short animations up to 30 seconds).
 *
 * Keeps large media blobs completely out of localStorage, React settings JSON,
 * and undo/redo history snapshots so QuotaExceededError and stale reverts cannot occur.
 */

export type CustomBackgroundKind = 'image' | 'video';

export interface ResolvedCustomBackground {
  id: string;
  url: string;
  kind: CustomBackgroundKind;
}

interface StoredMediaRecord {
  id: string;
  blob: Blob;
  kind: CustomBackgroundKind;
  name: string;
  updatedAt: number;
}

const DB_NAME = 'fx_freeplay_media_db';
const DB_VERSION = 1;
const STORE_NAME = 'custom_backgrounds';

const objectUrlCache = new Map<string, ResolvedCustomBackground>();
const inFlightLoads = new Map<string, Promise<ResolvedCustomBackground | null>>();
const listeners = new Set<(id: string | null) => void>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => resolve(null);
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function emitChange(id: string | null): void {
  for (const listener of listeners) {
    try {
      listener(id);
    } catch {
      /* ignore listener errors */
    }
  }
}

export function subscribeCustomBackground(listener: (id: string | null) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCachedCustomBackground(id: string | null | undefined): ResolvedCustomBackground | null {
  if (!id) return null;
  return objectUrlCache.get(id) ?? null;
}

export async function saveCustomBackground(
  blob: Blob,
  kind: CustomBackgroundKind,
  name: string = ''
): Promise<ResolvedCustomBackground> {
  const id = `bg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const url = URL.createObjectURL(blob);
  const resolved: ResolvedCustomBackground = { id, url, kind };

  // Cache immediately so UI and canvas render with zero delay
  objectUrlCache.set(id, resolved);

  const db = await openMediaDb();
  if (db) {
    await new Promise<void>((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const record: StoredMediaRecord = {
          id,
          blob,
          kind,
          name,
          updatedAt: Date.now(),
        };
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to save background media.'));
        tx.onabort = () => reject(tx.error ?? new Error('Background media save was aborted.'));
      } catch (err) {
        reject(err);
      }
    });
  }

  emitChange(id);
  return resolved;
}

export async function getCustomBackground(
  id: string | null | undefined
): Promise<ResolvedCustomBackground | null> {
  if (!id) return null;
  const cached = objectUrlCache.get(id);
  if (cached) return cached;

  const existing = inFlightLoads.get(id);
  if (existing) return existing;

  const loadPromise = (async (): Promise<ResolvedCustomBackground | null> => {
    try {
      const db = await openMediaDb();
      if (!db) return null;
      const record = await new Promise<StoredMediaRecord | null>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).get(id);
          req.onsuccess = () => resolve((req.result as StoredMediaRecord) ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      if (!record || !record.blob) return null;
      const url = URL.createObjectURL(record.blob);
      const resolved: ResolvedCustomBackground = {
        id: record.id,
        url,
        kind: record.kind === 'video' ? 'video' : 'image',
      };
      objectUrlCache.set(id, resolved);
      return resolved;
    } catch {
      return null;
    } finally {
      inFlightLoads.delete(id);
    }
  })();

  inFlightLoads.set(id, loadPromise);
  return loadPromise;
}

export async function deleteCustomBackground(id: string | null | undefined): Promise<void> {
  if (!id) return;
  const cached = objectUrlCache.get(id);
  if (cached) {
    try {
      URL.revokeObjectURL(cached.url);
    } catch {
      /* ignore */
    }
    objectUrlCache.delete(id);
  }

  const db = await openMediaDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  emitChange(null);
}

/**
 * Removes all stored background records except the provided keepId (prevents unbounded IndexedDB growth).
 */
export async function pruneCustomBackgrounds(keepId: string | null | undefined): Promise<void> {
  const db = await openMediaDb();
  if (!db) return;

  const keys = await new Promise<string[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () =>
        resolve(Array.isArray(req.result) ? req.result.map((k) => String(k)) : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });

  for (const key of keys) {
    if (keepId && key === keepId) continue;
    await deleteCustomBackground(key);
  }
}

/**
 * Helper to validate an uploaded background media file and enforce the 30-second max video rule.
 */
export async function validateBackgroundMediaFile(
  file: File
): Promise<{ ok: true; kind: CustomBackgroundKind } | { ok: false; error: string }> {
  const maxBytes = 50 * 1024 * 1024; // 50 MB (IndexedDB handles this easily)
  if (file.size > maxBytes) {
    return { ok: false, error: 'File size must be 50 MB or smaller.' };
  }

  const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(file.name);
  const isImage =
    file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name);

  if (!isVideo && !isImage) {
    return { ok: false, error: 'Please select an image, GIF, MP4, or WebM video file.' };
  }

  if (!isVideo) {
    return { ok: true, kind: 'image' };
  }

  const probeUrl = URL.createObjectURL(file);
  try {
    const duration = await new Promise<number>((resolve, reject) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      const timer = window.setTimeout(() => reject(new Error('timeout')), 6000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve(video.duration);
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('Could not read video metadata.'));
      };
      video.src = probeUrl;
    });
    if (!Number.isFinite(duration) || duration <= 0) {
      return { ok: false, error: 'Could not determine video duration.' };
    }
    if (duration > 30) {
      return {
        ok: false,
        error: `Video is ${Math.round(duration)}s long. Maximum allowed duration is 30 seconds.`,
      };
    }
    return { ok: true, kind: 'video' };
  } catch {
    return { ok: false, error: 'Could not read video metadata. Try an MP4 or WebM file.' };
  } finally {
    try {
      URL.revokeObjectURL(probeUrl);
    } catch {
      /* ignore */
    }
  }
}
