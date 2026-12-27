export type {
  DatabaseTableMeta,
  DatabaseTableColumn,
  DataMgmtAccountReport,
  DataManagementInspectionResult,
} from '@v2/types/electron';

export type DbKind = 'environment' | 'sources' | 'assets' | 'ohlcv';

export type InspectorSelection =
  | { kind: 'environment' }
  | { kind: 'account'; accountId: string }
  | { kind: 'sources'; accountId: string }
  | { kind: 'assets'; accountId: string }
  | { kind: 'partition'; accountId: string; timeframeId: string }
  | {
      kind: 'table';
      dbKind: DbKind;
      tableName: string;
      accountId?: string;
      timeframeId?: string;
    }
  | {
      kind: 'symbol_candles';
      accountId: string;
      timeframeId: string;
      symbolId: string;
      symbolName: string;
    };

export interface DatabaseTarget {
  dbKind: DbKind;
  accountId?: string;
  timeframeId?: string;
  title: string;
  dbPath?: string;
}
