import { utf8fromString } from '@exodus/bytes/utf8.js';
import { randomBytes } from '@noble/ciphers/webcrypto';
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  approveDevice,
  createRestoreInheritCertificate,
  decryptOpEnvelope,
  deriveVaultAuthToken,
  encryptOpEnvelope,
  getVaultDeviceSigningKey,
  restoreEncryptedBackup,
  verifyRestoreInheritCertificate,
  type DeviceIdentity,
  type EncryptedBackupFile,
  type EncryptedOpEnvelope,
  type RestoreInheritCertificate,
  type SecureRandomBytes,
  type VaultKeyBundle,
} from './crypto.ts';
import { advanceClockFromOps, compareHlc, logicalOperations, mergeOpLogs, type HlcClock, type OpEnvelope } from './oplog.ts';
import type { SyncMode, SyncStatus } from './types.ts';

export interface PeerTransport {
  readonly mode: Extract<SyncMode, 'p2p_direct' | 'p2p_non_storing_relay'>;
  isPeerOnline?(): boolean;
  exchange(outgoing: EncryptedOpEnvelope[], restoreCert?: RestoreInheritCertificate): Promise<EncryptedOpEnvelope[]>;
}

export interface StoringRelayClient {
  pushCiphertext(vaultId: string, envelopes: EncryptedOpEnvelope[]): Promise<{ accepted: number }>;
  pullCiphertext(vaultId: string, sinceHlc?: string): Promise<EncryptedOpEnvelope[]>;
}

export interface SelfHostedPlaintextClient {
  pushPlaintextOps(ops: OpEnvelope[]): Promise<{ accepted: number }>;
  pullPlaintextOps(sinceHlc?: string): Promise<OpEnvelope[]>;
}

export interface SyncResult {
  mergedOps: OpEnvelope[];
  updatedVault: VaultKeyBundle;
  sentCount: number;
  receivedCount: number;
  rejectedCount: number;
  status: SyncStatus;
}

export function createHttpEncryptedRelayClient(
  baseUrl: string,
  vault: VaultKeyBundle,
  fetchImpl: typeof fetch = fetch,
): StoringRelayClient {
  const token = deriveVaultAuthToken(vault);
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  const trimmed = baseUrl.replace(/\/+$/, '');
  return {
    async pushCiphertext(vaultId: string, envelopes: EncryptedOpEnvelope[]) {
      const res = await fetchImpl(`${trimmed}/api/e2ee/envelopes/${encodeURIComponent(vaultId)}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ envelopes }),
      });
      if (!res.ok) {
        throw new Error(`Relay push failed (${res.status})`);
      }
      return (await res.json()) as { accepted: number };
    },
    async pullCiphertext(vaultId: string, sinceHlc?: string) {
      const qs = sinceHlc ? `?sinceHlc=${encodeURIComponent(sinceHlc)}` : '';
      const res = await fetchImpl(`${trimmed}/api/e2ee/envelopes/${encodeURIComponent(vaultId)}${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        throw new Error(`Relay pull failed (${res.status})`);
      }
      const data = (await res.json()) as { envelopes: EncryptedOpEnvelope[] };
      return data.envelopes;
    },
  };
}

type LiveSyncControl = [
  kind: 'ready' | 'received',
  deviceId: string,
  session: string,
  recipient: string | null,
  count: number,
  digest: string,
];

interface LiveSyncFrame {
  session?: string;
  recipient?: string;
  envelope?: EncryptedOpEnvelope;
  control?: unknown;
  signature?: unknown;
  restoreCert?: RestoreInheritCertificate;
}

function digestEnvelopes(envelopes: EncryptedOpEnvelope[]): string {
  return bytesToHex(sha256(utf8fromString(JSON.stringify(envelopes))));
}

function liveSyncControlBytes(vaultId: string, control: LiveSyncControl): Uint8Array {
  return utf8fromString(JSON.stringify(['tracker-live-sync-v1', vaultId, control]));
}

function verifyLiveSyncControl(
  frame: LiveSyncFrame,
  vault: VaultKeyBundle,
  ownDeviceId: string,
  ownSession: string,
): LiveSyncControl | null {
  const { control, signature, restoreCert } = frame;
  if (
    !Array.isArray(control) || control.length !== 6 ||
    typeof signature !== 'string' || !/^[0-9a-f]{128}$/.test(signature)
  ) return null;
  const fields = control as LiveSyncControl;
  const [kind, deviceId, session, recipient, count, digest] = fields;
  if (
    (kind !== 'ready' && kind !== 'received') || typeof deviceId !== 'string' || deviceId === ownDeviceId ||
    typeof session !== 'string' || !/^[0-9a-f]{32}$/.test(session) ||
    (recipient !== null && recipient !== ownSession) || !Number.isSafeInteger(count) || count < 0 ||
    typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)
  ) return null;
  const publicKey = getVaultDeviceSigningKey(vault, deviceId, restoreCert);
  if (!publicKey || !ed25519.verify(hexToBytes(signature), liveSyncControlBytes(vault.vaultId, fields), hexToBytes(publicKey))) {
    return null;
  }
  return fields;
}

export function createWebSocketSignalingTransport(
  baseUrl: string,
  vault: VaultKeyBundle,
  identity: DeviceIdentity,
  { random = randomBytes, timeoutMs = 15_000 }: { random?: SecureRandomBytes; timeoutMs?: number } = {},
): PeerTransport {
  return {
    mode: 'p2p_non_storing_relay',
    async exchange(outgoing, restoreCert) {
      const session = bytesToHex(random(16));
      const digest = digestEnvelopes(outgoing);
      const signingKey = hexToBytes(identity.signingPrivateKeyHex);
      const trimmed = baseUrl.replace(/\/+$/, '').replace(/^http/, 'ws');
      const url = `${trimmed}/ws/signal/${encodeURIComponent(vault.vaultId)}?deviceId=${encodeURIComponent(identity.deviceId)}`;
      const socket = new WebSocket(url);
      return new Promise<EncryptedOpEnvelope[]>((resolve, reject) => {
        const peers = new Map<string, {
          deviceId: string;
          count: number;
          digest: string;
          incoming: EncryptedOpEnvelope[];
          received: boolean;
          acknowledged: boolean;
        }>();
        const sendControl = (kind: LiveSyncControl[0], recipient: string | null, count: number, checksum: string) => {
          const control: LiveSyncControl = [kind, identity.deviceId, session, recipient, count, checksum];
          const signature = bytesToHex(ed25519.sign(liveSyncControlBytes(vault.vaultId, control), signingKey));
          socket.send(JSON.stringify({ control, signature, restoreCert }));
        };
        const finish = (error: Error | null, incoming?: EncryptedOpEnvelope[]) => {
          clearTimeout(timer);
          socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
          if (socket.readyState < WebSocket.CLOSING) socket.close();
          if (error) reject(error);
          else resolve(incoming!);
        };
        const timer = setTimeout(() => {
          finish(new Error('No peer confirmed the exchange. Both devices must start live sync while online.'));
        }, timeoutMs);

        const confirmIfComplete = (peerSession: string) => {
          const peer = peers.get(peerSession)!;
          if (!peer.received && peer.incoming.length === peer.count && digestEnvelopes(peer.incoming) === peer.digest) {
            peer.received = true;
            sendControl('received', peerSession, peer.count, peer.digest);
          }
          if (peer.received && peer.acknowledged) finish(null, peer.incoming);
        };

        socket.onopen = () => {
          try {
            sendControl('ready', null, outgoing.length, digest);
          } catch (error) {
            finish(error as Error);
          }
        };
        socket.onmessage = (event) => {
          let frame: LiveSyncFrame;
          try {
            frame = JSON.parse(String(event.data));
          } catch {
            return;
          }
          if (!frame || typeof frame !== 'object') return;
          try {
            if (frame.envelope && typeof frame.session === 'string' && frame.recipient === session) {
              const peer = peers.get(frame.session);
              if (peer && !peer.received && peer.incoming.length < peer.count && frame.envelope.deviceId === peer.deviceId) {
                peer.incoming.push(frame.envelope);
                confirmIfComplete(frame.session);
              }
              return;
            }

            const control = verifyLiveSyncControl(frame, vault, identity.deviceId, session);
            if (!control) return;
            const [kind, deviceId, peerSession, recipient, count, checksum] = control;

            if (kind === 'ready') {
              if (peers.has(peerSession)) return;
              peers.set(peerSession, { deviceId, count, digest: checksum, incoming: [], received: false, acknowledged: false });
              if (recipient === null) sendControl('ready', peerSession, outgoing.length, digest);
              for (const envelope of outgoing) {
                socket.send(JSON.stringify({ session, recipient: peerSession, envelope }));
              }
            } else {
              const peer = peers.get(peerSession);
              if (recipient !== session || peer?.deviceId !== deviceId || count !== outgoing.length || checksum !== digest) return;
              peer.acknowledged = true;
            }
            confirmIfComplete(peerSession);
          } catch (error) {
            finish(error as Error);
          }
        };
        socket.onerror = () => finish(new Error('Could not connect to the live sync relay.'));
        socket.onclose = () => finish(new Error('The live sync connection closed before a peer confirmed the exchange.'));
      });
    },
  };
}

function findLocalRestoreCert(
  ops: OpEnvelope[],
  vault: VaultKeyBundle,
  identity: DeviceIdentity,
): RestoreInheritCertificate | undefined {
  let latest: { hlc: string; certificate: RestoreInheritCertificate } | undefined;
  for (const op of ops) {
    if (
      op.payload.type === 'device_restore_inherit' &&
      op.deviceId === identity.deviceId &&
      op.payload.newDeviceId === identity.deviceId &&
      (!latest || compareHlc(op.hlc, latest.hlc) > 0)
    ) {
      latest = {
        hlc: op.hlc,
        certificate: {
          version: 1,
          vaultId: vault.vaultId,
          newDeviceId: op.payload.newDeviceId,
          newDeviceSigningPublicKeyHex: op.payload.newDeviceSigningPublicKeyHex,
          inheritedAt: op.payload.inheritedAt,
          recoverySignatureHex: op.payload.recoverySignatureHex,
        },
      };
    }
  }
  return latest?.certificate;
}

function decryptIncomingBatch(
  envelopes: EncryptedOpEnvelope[],
  vault: VaultKeyBundle,
): { decrypted: OpEnvelope[]; updatedVault: VaultKeyBundle; rejectedCount: number } {
  let nextVault = vault;
  const decrypted: OpEnvelope[] = [];
  let rejectedCount = 0;

  for (const env of envelopes) {
    try {
      const op = decryptOpEnvelope(env, nextVault);
      if (
        env.restoreCert &&
        env.restoreCert.newDeviceId === env.deviceId &&
        !Object.hasOwn(nextVault.approvedDevices, env.deviceId) &&
        verifyRestoreInheritCertificate(env.restoreCert, nextVault)
      ) {
        nextVault = approveDevice(
          nextVault,
          env.restoreCert.newDeviceId,
          env.restoreCert.newDeviceSigningPublicKeyHex,
        );
      }
      decrypted.push(op);
    } catch {
      rejectedCount += 1;
    }
  }
  return { decrypted, updatedVault: nextVault, rejectedCount };
}

function encryptedSyncStatus(
  mode: PeerTransport['mode'] | 'e2ee_storing_relay',
  nowIso: string,
  rejectedCount: number,
): SyncStatus {
  return {
    mode,
    requiresBothOnline: mode !== 'e2ee_storing_relay',
    pendingChanges: 0,
    lastAttemptAt: nowIso,
    ...(rejectedCount === 0
      ? { lastSuccessAt: nowIso }
      : { lastError: `Sync incomplete. Rejected ${rejectedCount} incoming operation(s).` }),
  };
}

/**
 * Restores an encrypted backup on a device (fresh or with existing data):
 * - Adopts the backup's vault so the device can rejoin the original vault.
 * - Authorizes the current device via a vault-recovery certificate.
 * - Emits a `device_restore_inherit` op so all other paired devices are notified.
 * - Merges the logs and carries recovered peer ops under the restoring device's signature.
 */
export function restoreBackupAndMerge(
  currentOps: OpEnvelope[],
  currentVault: VaultKeyBundle | null,
  identity: DeviceIdentity,
  backup: EncryptedBackupFile,
  passphrase: string,
  clock: HlcClock,
  nowIso = new Date().toISOString(),
): { mergedOps: OpEnvelope[]; vault: VaultKeyBundle; restoreCert: RestoreInheritCertificate; restoredOpCount: number } {
  const restored = restoreEncryptedBackup(backup, passphrase);
  const recoveryVault = currentVault?.vaultId === restored.vault.vaultId
    ? mergeSameVaultForRestore(currentVault, restored.vault)
    : restored.vault;
  if (recoveryVault.revokedDeviceIds.includes(identity.deviceId)) {
    throw new Error('This device is revoked from the backup vault.');
  }
  advanceClockFromOps(clock, currentOps);
  advanceClockFromOps(clock, restored.ops);

  const restoreCert = createRestoreInheritCertificate(recoveryVault, identity, nowIso);
  const adoptedVault = approveDevice(
    recoveryVault,
    identity.deviceId,
    identity.signingPublicKeyHex,
  );

  const crossVault = currentVault !== null && currentVault.vaultId !== adoptedVault.vaultId;
  const keptOps = crossVault ? [] : currentOps;
  const alreadyCarried = new Set(keptOps.flatMap(({ deviceId, payload }) =>
    deviceId === identity.deviceId && payload.type === 'recover_operation' ? [payload.operation.opId] : [],
  ));
  const historyToCarry = logicalOperations(crossVault ? [...currentOps, ...restored.ops] : restored.ops);
  const recoveryOps: OpEnvelope[] = [];
  for (const operation of historyToCarry) {
    if (operation.deviceId === identity.deviceId) {
      recoveryOps.push(operation);
    } else if (!alreadyCarried.has(operation.opId)) {
      const hlc = clock.tick();
      recoveryOps.push({
        opId: `recover-op-${hlc}`,
        deviceId: identity.deviceId,
        hlc,
        payload: { type: 'recover_operation', operation },
      });
    }
  }

  const inheritHlc = clock.tick();
  const inheritOp: OpEnvelope = {
    opId: `restore-inherit-${inheritHlc}`,
    deviceId: identity.deviceId,
    hlc: inheritHlc,
    payload: {
      type: 'device_restore_inherit',
      newDeviceId: identity.deviceId,
      newDeviceSigningPublicKeyHex: identity.signingPublicKeyHex,
      inheritedAt: nowIso,
      recoverySignatureHex: restoreCert.recoverySignatureHex,
      note: crossVault
        ? `Device ${identity.deviceId} restored backup and merged local ops from vault ${currentVault.vaultId}.`
        : `Device ${identity.deviceId} restored from encrypted backup and rejoined vault ${adoptedVault.vaultId}.`,
    },
  };

  const mergedOps = mergeOpLogs(keptOps, [...recoveryOps, inheritOp]);
  return {
    mergedOps,
    vault: adoptedVault,
    restoreCert,
    restoredOpCount: restored.ops.length,
  };
}

function mergeSameVaultForRestore(current: VaultKeyBundle, backup: VaultKeyBundle): VaultKeyBundle {
  if (current.keyVersion === backup.keyVersion && current.vaultKeyHex !== backup.vaultKeyHex) {
    throw new Error('The backup key does not match the local key for this vault version.');
  }
  const backupIsNewer = backup.keyVersion > current.keyVersion;
  const vault = backupIsNewer ? backup : current;
  const approvedDevices = backupIsNewer
    ? { ...current.approvedDevices, ...backup.approvedDevices }
    : { ...backup.approvedDevices, ...current.approvedDevices };
  const revokedDeviceIds = [...new Set([
    ...(backupIsNewer
      ? current.revokedDeviceIds.filter((id) => !Object.hasOwn(backup.approvedDevices, id))
      : current.revokedDeviceIds),
    ...(backupIsNewer
      ? backup.revokedDeviceIds
      : backup.revokedDeviceIds.filter((id) => !Object.hasOwn(current.approvedDevices, id))),
  ])];
  for (const revokedId of revokedDeviceIds) delete approvedDevices[revokedId];
  return { ...vault, approvedDevices, revokedDeviceIds };
}

/**
 * Direct P2P (or non-storing relay) sync: requires both peers online simultaneously.
 * Only encrypts & signs ops authored by `identity.deviceId` (never re-signs peer ops).
 */
export async function syncWithDirectPeer(
  localOps: OpEnvelope[],
  vault: VaultKeyBundle,
  identity: DeviceIdentity,
  transport: PeerTransport,
  nowIso = new Date().toISOString(),
  random?: SecureRandomBytes,
): Promise<SyncResult> {
  const ownOps = localOps.filter((op) => op.deviceId === identity.deviceId);
  if (transport.isPeerOnline?.() === false) {
    return {
      mergedOps: localOps,
      updatedVault: vault,
      sentCount: 0,
      receivedCount: 0,
      rejectedCount: 0,
      status: {
        mode: transport.mode,
        requiresBothOnline: true,
        pendingChanges: ownOps.length,
        lastAttemptAt: nowIso,
        lastError: 'Peer is offline; direct/non-storing relay sync requires both devices online.',
      },
    };
  }

  try {
    const restoreCert = findLocalRestoreCert(localOps, vault, identity);
    const encryptedOut = ownOps.map((op) => encryptOpEnvelope(op, vault, identity, restoreCert, random));
    const encryptedIn = await transport.exchange(encryptedOut, restoreCert);
    const { decrypted, updatedVault, rejectedCount } = decryptIncomingBatch(encryptedIn, vault);
    const mergedOps = mergeOpLogs(localOps, decrypted);

    return {
      mergedOps,
      updatedVault,
      sentCount: encryptedOut.length,
      receivedCount: decrypted.length,
      rejectedCount,
      status: encryptedSyncStatus(transport.mode, nowIso, rejectedCount),
    };
  } catch (err) {
    return {
      mergedOps: localOps,
      updatedVault: vault,
      sentCount: 0,
      receivedCount: 0,
      rejectedCount: 0,
      status: {
        mode: transport.mode,
        requiresBothOnline: true,
        pendingChanges: ownOps.length,
        lastAttemptAt: nowIso,
        lastError: (err as Error).message,
      },
    };
  }
}

/**
 * Asynchronous ciphertext-only storing relay sync (public multi-user E2EE mode).
 * Only signs ops authored by `identity.deviceId` so repeat sync after peer pulls always succeeds.
 */
export async function syncWithEncryptedRelay(
  localOps: OpEnvelope[],
  vault: VaultKeyBundle,
  identity: DeviceIdentity,
  client: StoringRelayClient,
  nowIso = new Date().toISOString(),
  random?: SecureRandomBytes,
): Promise<SyncResult> {
  try {
    const restoreCert = findLocalRestoreCert(localOps, vault, identity);
    const ownOps = localOps.filter((op) => op.deviceId === identity.deviceId);
    const encryptedOut = ownOps.map((op) => encryptOpEnvelope(op, vault, identity, restoreCert, random));
    // A first sync registers the vault even when the device has no ops to push.
    await client.pushCiphertext(vault.vaultId, encryptedOut);
    const encryptedIn = await client.pullCiphertext(vault.vaultId);
    const { decrypted, updatedVault, rejectedCount } = decryptIncomingBatch(encryptedIn, vault);
    const mergedOps = mergeOpLogs(localOps, decrypted);

    return {
      mergedOps,
      updatedVault,
      sentCount: encryptedOut.length,
      receivedCount: decrypted.length,
      rejectedCount,
      status: encryptedSyncStatus('e2ee_storing_relay', nowIso, rejectedCount),
    };
  } catch (err) {
    return {
      mergedOps: localOps,
      updatedVault: vault,
      sentCount: 0,
      receivedCount: 0,
      rejectedCount: 0,
      status: {
        mode: 'e2ee_storing_relay',
        requiresBothOnline: false,
        pendingChanges: localOps.length,
        lastAttemptAt: nowIso,
        lastError: (err as Error).message,
      },
    };
  }
}

/**
 * Optional unencrypted self-hosted single-user mode where the server also runs @tracker/core.
 */
export async function syncWithSelfHostedServer(
  localOps: OpEnvelope[],
  client: SelfHostedPlaintextClient,
  nowIso = new Date().toISOString(),
): Promise<Omit<SyncResult, 'updatedVault'>> {
  try {
    await client.pushPlaintextOps(localOps);
    const remoteOps = await client.pullPlaintextOps();
    const mergedOps = mergeOpLogs(localOps, remoteOps);
    return {
      mergedOps,
      sentCount: localOps.length,
      receivedCount: remoteOps.length,
      rejectedCount: 0,
      status: {
        mode: 'self_hosted_unencrypted',
        requiresBothOnline: false,
        pendingChanges: 0,
        lastAttemptAt: nowIso,
        lastSuccessAt: nowIso,
      },
    };
  } catch (err) {
    return {
      mergedOps: localOps,
      sentCount: 0,
      receivedCount: 0,
      rejectedCount: 0,
      status: {
        mode: 'self_hosted_unencrypted',
        requiresBothOnline: false,
        pendingChanges: localOps.length,
        lastAttemptAt: nowIso,
        lastError: (err as Error).message,
      },
    };
  }
}
