import {
  generateDeviceIdentity,
  generateVaultKey,
  projectStoredTracker,
  type DeviceIdentity,
  type OpEnvelope,
  type TrackerState,
  type VaultKeyBundle,
} from '@tracker/core';

const DB_NAME = 'language-tracker-db';
const DB_VERSION = 1;
const STORE_KV = 'kv';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

type StoredTracker = {
  identity: DeviceIdentity;
  vault: VaultKeyBundle;
  ops: OpEnvelope[];
  snapshot: TrackerState | null;
  revision: number;
};

async function writeAfterRead<T>(
  readKeys: string[],
  update: (store: IDBObjectStore, values: unknown[]) => T,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const store = tx.objectStore(STORE_KV);
      const reads = readKeys.map((key) => store.get(key));
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      // Keep writes in the last read's request event, while the transaction is active.
      reads.at(-1)!.onsuccess = () => {
        try {
          result = update(store, reads.map((request) => request.result));
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
    });
  } finally {
    db.close();
  }
}

export class StaleTrackerError extends Error {
  constructor() {
    super('Tracker data changed in another tab. The latest data was loaded. Retry your edit.');
  }
}

export class IndexedDbStorage {
  async load() {
    const stored = await writeAfterRead<StoredTracker>(
      ['identity', 'vault', 'ops', 'snapshot', 'revision'],
      (store, [savedIdentity, savedVault, ops, snapshot, revision]) => {
        const identity = (savedIdentity as DeviceIdentity | undefined) ?? generateDeviceIdentity();
        const vault = (savedVault as VaultKeyBundle | undefined) ?? generateVaultKey(undefined, identity);
        if (!savedIdentity) store.put(identity, 'identity');
        if (!savedVault) store.put(vault, 'vault');
        return {
          identity,
          vault,
          ops: (ops as OpEnvelope[] | undefined) ?? [],
          snapshot: (snapshot as TrackerState | undefined) ?? null,
          revision: (revision as number | undefined) ?? 0,
        };
      },
    );
    const { identity, vault, ops, snapshot, revision } = stored;
    return { ...projectStoredTracker(identity, vault, ops, snapshot), revision };
  }

  async replaceOps(
    expectedRevision: number,
    ops: OpEnvelope[],
    snapshot: TrackerState,
    vault?: VaultKeyBundle,
  ): Promise<number> {
    return writeAfterRead(['revision'], (store, [revision]) => {
      if ((revision ?? 0) !== expectedRevision) throw new StaleTrackerError();
      const nextRevision = expectedRevision + 1;
      store.put(ops, 'ops');
      store.put(snapshot, 'snapshot');
      if (vault) store.put(vault, 'vault');
      store.put(nextRevision, 'revision');
      return nextRevision;
    });
  }
}
