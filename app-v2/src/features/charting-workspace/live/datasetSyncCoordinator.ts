/**
 * Coordinates historical dataset loading and missing-timeframe imports across
 * multiple chart instances:
 * - Deduplicates concurrent loadTimeframeDataset calls for the same (symbol, timeframe).
 * - Serializes missing-data switchTimeframeImport calls through a FIFO queue so
 *   mt5DataHandler's activeImports lock never rejects simultaneous multi-chart cells.
 */

const inFlightQueries = new Map<string, Promise<unknown>>();
const inFlightLoads = new Map<string, Promise<unknown>>();
const inFlightImports = new Map<string, Promise<unknown>>();
let importQueueTail: Promise<unknown> = Promise.resolve();

export function deduplicatedCandleQuery<T>(
  symbol: string,
  timeframe: string,
  limit: number,
  fetcher: () => Promise<T>
): Promise<T> {
  const key = `${symbol.trim()}::${timeframe.trim()}::${limit}`;
  const existing = inFlightQueries.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = fetcher().finally(() => {
    if (inFlightQueries.get(key) === promise) {
      inFlightQueries.delete(key);
    }
  });
  inFlightQueries.set(key, promise);
  return promise;
}

export function deduplicatedDatasetLoad<T>(
  symbol: string,
  timeframe: string,
  loader: () => Promise<T>
): Promise<T> {
  const key = `${symbol.trim()}::${timeframe.trim()}`;
  const existing = inFlightLoads.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = loader().finally(() => {
    if (inFlightLoads.get(key) === promise) {
      inFlightLoads.delete(key);
    }
  });
  inFlightLoads.set(key, promise);
  return promise;
}

export function serializedTimeframeImport<T>(
  symbol: string,
  timeframe: string,
  importer: () => Promise<T>
): Promise<T> {
  const key = `${symbol.trim()}::${timeframe.trim()}`;
  const existing = inFlightImports.get(key);
  if (existing) {
    return existing as Promise<T>;
  }

  const run = importQueueTail.then(() => importer());
  const tracked = run.finally(() => {
    if (inFlightImports.get(key) === tracked) {
      inFlightImports.delete(key);
    }
  });
  inFlightImports.set(key, tracked);
  importQueueTail = tracked.catch(() => {});
  return tracked;
}
