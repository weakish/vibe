import structuredClone from '@ungap/structured-clone';
import { generateDeviceIdentity, generateVaultKey, type DeviceIdentity, type SecureRandomBytes, type VaultKeyBundle } from './crypto.ts';
import { HlcClock, advanceClockFromOps, materializeOpLog, type OpEnvelope } from './oplog.ts';
import type { TrackerState } from './types.ts';

export interface TrackerStorage {
  loadOps(): Promise<OpEnvelope[]>;
  appendOps(ops: OpEnvelope[]): Promise<void>;
  replaceOps(ops: OpEnvelope[], snapshot?: TrackerState): Promise<void>;
  loadSnapshot(): Promise<TrackerState | null>;
  saveSnapshot(state: TrackerState): Promise<void>;
  loadIdentity(): Promise<DeviceIdentity | null>;
  saveIdentity(identity: DeviceIdentity): Promise<void>;
  loadVault(): Promise<VaultKeyBundle | null>;
  saveVault(vault: VaultKeyBundle): Promise<void>;
}

export async function loadTracker(storage: TrackerStorage, random?: SecureRandomBytes) {
  let identity = await storage.loadIdentity();
  if (!identity) {
    identity = generateDeviceIdentity(undefined, random);
    await storage.saveIdentity(identity);
  }
  let vault = await storage.loadVault();
  if (!vault) {
    vault = generateVaultKey(undefined, identity, random);
    await storage.saveVault(vault);
  }
  const ops = await storage.loadOps();
  const snapshot = await storage.loadSnapshot();
  return projectStoredTracker(identity, vault, ops, snapshot);
}

export function projectStoredTracker(
  identity: DeviceIdentity,
  vault: VaultKeyBundle,
  ops: OpEnvelope[],
  snapshot: TrackerState | null,
) {
  const clock = new HlcClock(identity.deviceId);
  advanceClockFromOps(clock, ops);
  const state = materializeOpLog(ops, identity.deviceId);
  if (snapshot) {
    state.undoStack = snapshot.undoStack;
    state.syncStatus = snapshot.syncStatus;
  }
  return { identity, vault, ops, clock, state };
}

export class InMemoryStorage implements TrackerStorage {
  private ops: OpEnvelope[] = [];
  private snapshot: TrackerState | null = null;
  private identity: DeviceIdentity | null = null;
  private vault: VaultKeyBundle | null = null;

  async loadOps(): Promise<OpEnvelope[]> {
    return structuredClone(this.ops);
  }

  async appendOps(ops: OpEnvelope[]): Promise<void> {
    const existing = new Set(this.ops.map((o) => o.opId));
    for (const op of ops) {
      if (!existing.has(op.opId)) {
        this.ops.push(structuredClone(op));
        existing.add(op.opId);
      }
    }
  }

  async replaceOps(ops: OpEnvelope[], snapshot?: TrackerState): Promise<void> {
    const nextOps = structuredClone(ops);
    if (snapshot) this.snapshot = structuredClone(snapshot);
    this.ops = nextOps;
  }

  async loadSnapshot(): Promise<TrackerState | null> {
    return this.snapshot ? structuredClone(this.snapshot) : null;
  }

  async saveSnapshot(state: TrackerState): Promise<void> {
    this.snapshot = structuredClone(state);
  }

  async loadIdentity(): Promise<DeviceIdentity | null> {
    return this.identity ? structuredClone(this.identity) : null;
  }

  async saveIdentity(identity: DeviceIdentity): Promise<void> {
    this.identity = structuredClone(identity);
  }

  async loadVault(): Promise<VaultKeyBundle | null> {
    return this.vault ? structuredClone(this.vault) : null;
  }

  async saveVault(vault: VaultKeyBundle): Promise<void> {
    this.vault = structuredClone(vault);
  }
}
