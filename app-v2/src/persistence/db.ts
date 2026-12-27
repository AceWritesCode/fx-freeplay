import { V2_MIGRATIONS, V2_UI_DB_NAME, V2_UI_DB_VERSION } from './schema.ts';

let dbInstance: IDBDatabase | null = null;
let openPromise: Promise<IDBDatabase> | null = null;

/**
 * Opens and initializes the isolated FXFreeplayV2_UI IndexedDB database.
 * Runs any pending schema migrations cleanly and never touches legacy databases.
 */
export async function openV2Database(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB is unavailable in this environment.');
  }
  if (dbInstance) return dbInstance;
  if (openPromise) return openPromise;

  openPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(V2_UI_DB_NAME, V2_UI_DB_VERSION);

    request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
      const db = request.result;
      const previousVersion = event.oldVersion || 0;

      for (const migration of V2_MIGRATIONS) {
        if (migration.version > previousVersion && migration.version <= V2_UI_DB_VERSION) {
          migration.up(db);
        }
      }
    };

    request.onsuccess = () => {
      dbInstance = request.result;
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
        openPromise = null;
      };
      resolve(dbInstance);
    };

    request.onerror = () => {
      openPromise = null;
      reject(request.error ?? new Error('Failed to open V2 UI IndexedDB.'));
    };

    request.onblocked = () => {
      openPromise = null;
      reject(new Error('V2 UI IndexedDB open request was blocked.'));
    };
  });

  return openPromise;
}

export async function readRecord<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openV2Database();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);

    let value: T | undefined;
    req.onsuccess = () => {
      value = req.result as T | undefined;
    };

    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error ?? new Error(`Failed reading "${key}" from "${storeName}".`));
    tx.onabort = () => reject(tx.error ?? new Error(`Read transaction aborted on "${storeName}".`));
  });
}

export async function writeRecord<T>(storeName: string, key: string, value: T): Promise<void> {
  const db = await openV2Database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(value, key);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed writing "${key}" to "${storeName}".`));
    tx.onabort = () => reject(tx.error ?? new Error(`Write transaction aborted on "${storeName}".`));
  });
}

export async function deleteRecord(storeName: string, key: string): Promise<void> {
  const db = await openV2Database();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error(`Failed deleting "${key}" from "${storeName}".`));
    tx.onabort = () => reject(tx.error ?? new Error(`Delete transaction aborted on "${storeName}".`));
  });
}
