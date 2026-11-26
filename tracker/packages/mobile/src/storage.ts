import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import type {
  DeviceIdentity,
  OpEnvelope,
  TrackerState,
  TrackerStorage,
  VaultKeyBundle,
} from '@tracker/core';

const DB_NAME = 'tracker_mobile.db';
const IDENTITY_KEY = 'tracker_device_identity_v1';
const VAULT_KEY = 'tracker_vault_key_v1';
const ALTERNATE_VAULT_KEY = 'tracker_vault_key_alternate_v1';

export class MobileSqliteSecureStorage implements TrackerStorage {
  private dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

  private async db(): Promise<SQLite.SQLiteDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = (async () => {
        const database = await SQLite.openDatabaseAsync(DB_NAME);
        await database.execAsync(`
          CREATE TABLE IF NOT EXISTS ops (
            op_id TEXT PRIMARY KEY,
            hlc TEXT NOT NULL,
            payload_json TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS kv (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL
          );
        `);
        return database;
      })();
    }
    return this.dbPromise;
  }

  async loadOps(): Promise<OpEnvelope[]> {
    const database = await this.db();
    const rows = await database.getAllAsync<{ payload_json: string }>(
      'SELECT payload_json FROM ops ORDER BY hlc ASC',
    );
    return rows.map((r) => JSON.parse(r.payload_json) as OpEnvelope);
  }

  async appendOps(ops: OpEnvelope[]): Promise<void> {
    const database = await this.db();
    for (const op of ops) {
      await database.runAsync(
        'INSERT OR IGNORE INTO ops (op_id, hlc, payload_json) VALUES (?, ?, ?)',
        [op.opId, op.hlc, JSON.stringify(op)],
      );
    }
  }

  async replaceOps(ops: OpEnvelope[], snapshot?: TrackerState, vault?: VaultKeyBundle): Promise<void> {
    const database = await this.db();
    await database.withExclusiveTransactionAsync(async (transaction) => {
      await transaction.runAsync('DELETE FROM ops');
      for (const op of ops) {
        await transaction.runAsync(
          'INSERT OR IGNORE INTO ops (op_id, hlc, payload_json) VALUES (?, ?, ?)',
          [op.opId, op.hlc, JSON.stringify(op)],
        );
      }
      if (snapshot) {
        await transaction.runAsync(
          'INSERT OR REPLACE INTO kv (key, value_json) VALUES (?, ?)',
          ['snapshot', JSON.stringify(snapshot)],
        );
      }
      if (vault) await this.stageVault(transaction, vault);
    });
  }

  async loadSnapshot(): Promise<TrackerState | null> {
    const database = await this.db();
    const row = await database.getFirstAsync<{ value_json: string }>(
      'SELECT value_json FROM kv WHERE key = ?',
      ['snapshot'],
    );
    return row ? (JSON.parse(row.value_json) as TrackerState) : null;
  }

  async saveSnapshot(state: TrackerState): Promise<void> {
    const database = await this.db();
    await database.runAsync(
      'INSERT OR REPLACE INTO kv (key, value_json) VALUES (?, ?)',
      ['snapshot', JSON.stringify(state)],
    );
  }

  async loadIdentity(): Promise<DeviceIdentity | null> {
    const raw = await SecureStore.getItemAsync(IDENTITY_KEY);
    return raw ? (JSON.parse(raw) as DeviceIdentity) : null;
  }

  async saveIdentity(identity: DeviceIdentity): Promise<void> {
    await SecureStore.setItemAsync(IDENTITY_KEY, JSON.stringify(identity));
  }

  async loadVault(): Promise<VaultKeyBundle | null> {
    const database = await this.db();
    const key = await this.loadVaultSlot(database);
    const raw = await SecureStore.getItemAsync(key ?? VAULT_KEY);
    if (!raw && key) throw new Error('The active vault is missing from SecureStore.');
    return raw ? (JSON.parse(raw) as VaultKeyBundle) : null;
  }

  async saveVault(vault: VaultKeyBundle): Promise<void> {
    const database = await this.db();
    await database.withExclusiveTransactionAsync((transaction) => this.stageVault(transaction, vault));
  }

  private async loadVaultSlot(database: SQLite.SQLiteDatabase): Promise<string | null> {
    const row = await database.getFirstAsync<{ value_json: string }>(
      'SELECT value_json FROM kv WHERE key = ?', ['vault_key_slot'],
    );
    return row ? JSON.parse(row.value_json) as string : null;
  }

  private async stageVault(database: SQLite.SQLiteDatabase, vault: VaultKeyBundle): Promise<void> {
    // Acquire the SQLite write lock before choosing the inactive SecureStore slot.
    await database.runAsync(
      'INSERT OR IGNORE INTO kv (key, value_json) VALUES (?, ?)',
      ['vault_key_slot', JSON.stringify(VAULT_KEY)],
    );
    const activeKey = await this.loadVaultSlot(database);
    const nextKey = activeKey === VAULT_KEY ? ALTERNATE_VAULT_KEY : VAULT_KEY;
    await SecureStore.setItemAsync(nextKey, JSON.stringify(vault));
    // The old slot remains readable if SQLite rolls back the new log and slot pointer.
    await database.runAsync(
      'UPDATE kv SET value_json = ? WHERE key = ?', [JSON.stringify(nextKey), 'vault_key_slot'],
    );
  }
}
