import { utf8fromString, utf8fromStringLoose, utf8toString } from '@exodus/bytes/utf8.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { randomBytes } from '@noble/ciphers/webcrypto';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf';
import { scrypt } from '@noble/hashes/scrypt';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import type { OpEnvelope } from './oplog.ts';

export type SecureRandomBytes = (length: number) => Uint8Array;

export interface DeviceIdentity {
  deviceId: string;
  signingPrivateKeyHex: string;
  signingPublicKeyHex: string;
  exchangePrivateKeyHex: string;
  exchangePublicKeyHex: string;
}

export interface VaultKeyBundle {
  vaultId: string;
  keyVersion: number;
  vaultKeyHex: string; // 32-byte symmetric master key
  /** Map of approved deviceId -> Ed25519 signingPublicKeyHex. */
  approvedDevices: Record<string, string>;
  revokedDeviceIds: string[];
}

export interface RestoreInheritCertificate {
  version: 1;
  vaultId: string;
  newDeviceId: string;
  newDeviceSigningPublicKeyHex: string;
  inheritedAt: string;
  recoverySignatureHex: string;
}

export interface EncryptedOpEnvelope {
  version: 1;
  vaultId: string;
  keyVersion: number;
  opId: string;
  deviceId: string;
  hlc: string;
  nonceHex: string;
  ciphertextHex: string;
  signatureHex: string;
  /** Optional certificate proving a fresh restored device possessed the vault key to rejoin. */
  restoreCert?: RestoreInheritCertificate;
}

export interface PairingRequest {
  version: 1;
  deviceId: string;
  exchangePublicKeyHex: string;
  signingPublicKeyHex: string;
}

export interface PairingOffer {
  version: 1;
  vaultId: string;
  inviter: PairingRequest;
  comparisonCode: string; // 6-digit SAS code verified out-of-band / QR
}

export interface EncryptedKeyTransfer {
  version: 1;
  fromDeviceId: string;
  toDeviceId: string;
  ephemeralPublicKeyHex: string;
  nonceHex: string;
  ciphertextHex: string;
  signatureHex: string;
}

export interface EncryptedBackupFile {
  format: 'tracker-e2ee-backup';
  version: 1;
  createdAt: string;
  vaultId: string;
  kdf: {
    algorithm: 'scrypt';
    saltHex: string;
    N: number;
    r: number;
    p: number;
  };
  nonceHex: string;
  ciphertextHex: string;
}

export function generateDeviceIdentity(
  deviceId?: string,
  random: SecureRandomBytes = randomBytes,
): DeviceIdentity {
  const signingPriv = random(32);
  const signingPub = ed25519.getPublicKey(signingPriv);
  const exchangePriv = random(32);
  const exchangePub = x25519.getPublicKey(exchangePriv);
  const id = deviceId ?? `dev-${bytesToHex(sha256(signingPub)).slice(0, 12)}`;
  return {
    deviceId: id,
    signingPrivateKeyHex: bytesToHex(signingPriv),
    signingPublicKeyHex: bytesToHex(signingPub),
    exchangePrivateKeyHex: bytesToHex(exchangePriv),
    exchangePublicKeyHex: bytesToHex(exchangePub),
  };
}

export function generateVaultKey(
  vaultId?: string,
  creator?: DeviceIdentity,
  random: SecureRandomBytes = randomBytes,
): VaultKeyBundle {
  const key = random(32);
  const id = vaultId ?? `vault-${bytesToHex(random(8))}`;
  const approvedDevices: Record<string, string> = {};
  if (creator) {
    approvedDevices[creator.deviceId] = creator.signingPublicKeyHex;
  }
  return {
    vaultId: id,
    keyVersion: 1,
    vaultKeyHex: bytesToHex(key),
    approvedDevices,
    revokedDeviceIds: [],
  };
}

export function approveDevice(
  vault: VaultKeyBundle,
  deviceId: string,
  signingPublicKeyHex: string,
): VaultKeyBundle {
  return {
    ...vault,
    approvedDevices: {
      ...vault.approvedDevices,
      [deviceId]: signingPublicKeyHex,
    },
    revokedDeviceIds: vault.revokedDeviceIds.filter((id) => id !== deviceId),
  };
}

function deriveSubKey(masterKeyHex: string, info: string): Uint8Array {
  return hkdf(sha256, hexToBytes(masterKeyHex), undefined, utf8fromString(info), 32);
}

/**
 * Derives a deterministic Ed25519 recovery keypair from the vault master key.
 * A fresh device that decrypts an encrypted backup proves possession of `vaultKeyHex`
 * by signing a RestoreInheritCertificate with this key, allowing it to rejoin the vault
 * while notifying existing peers without requiring an active peer online.
 * Note: A revoked device retaining vaultKeyHex could forge a certificate under a fresh ID;
 * for this listening-hours tracker, easy backup restoration is prioritized over multi-device approval.
 * In high-threat situations where a revoked device is untrusted, rotate vaultKeyHex + keyVersion.
 */
function deriveVaultRecoveryPrivateKey(vault: VaultKeyBundle): Uint8Array {
  return deriveSubKey(vault.vaultKeyHex, `tracker-vault-recovery-ed25519-v1:${vault.vaultId}`);
}

export function createRestoreInheritCertificate(
  vault: VaultKeyBundle,
  newDevice: DeviceIdentity,
  inheritedAt = new Date().toISOString(),
): RestoreInheritCertificate {
  const priv = deriveVaultRecoveryPrivateKey(vault);
  const msg = sha256(
    utf8fromString(
      `tracker-restore-inherit-v1:${vault.vaultId}:${newDevice.deviceId}:${newDevice.signingPublicKeyHex}:${inheritedAt}`,
    ),
  );
  const sig = ed25519.sign(msg, priv);
  return {
    version: 1,
    vaultId: vault.vaultId,
    newDeviceId: newDevice.deviceId,
    newDeviceSigningPublicKeyHex: newDevice.signingPublicKeyHex,
    inheritedAt,
    recoverySignatureHex: bytesToHex(sig),
  };
}

export function verifyRestoreInheritCertificate(
  cert: RestoreInheritCertificate,
  vault: VaultKeyBundle,
): boolean {
  if (cert.version !== 1 || cert.vaultId !== vault.vaultId) return false;
  if (vault.revokedDeviceIds.includes(cert.newDeviceId)) return false;
  if (!/^[0-9a-f]+$/i.test(cert.recoverySignatureHex) || cert.recoverySignatureHex.length % 2 !== 0) {
    return false;
  }
  try {
    const pub = ed25519.getPublicKey(deriveVaultRecoveryPrivateKey(vault));
    const msg = sha256(
      utf8fromString(
        `tracker-restore-inherit-v1:${cert.vaultId}:${cert.newDeviceId}:${cert.newDeviceSigningPublicKeyHex}:${cert.inheritedAt}`,
      ),
    );
    return ed25519.verify(hexToBytes(cert.recoverySignatureHex), msg, pub);
  } catch {
    return false;
  }
}

export function getVaultDeviceSigningKey(
  vault: VaultKeyBundle,
  deviceId: string,
  restoreCert?: RestoreInheritCertificate,
): string | undefined {
  if (vault.revokedDeviceIds.includes(deviceId)) return undefined;
  if (Object.hasOwn(vault.approvedDevices, deviceId)) return vault.approvedDevices[deviceId];
  if (restoreCert?.newDeviceId === deviceId && verifyRestoreInheritCertificate(restoreCert, vault)) {
    return restoreCert.newDeviceSigningPublicKeyHex;
  }
  return undefined;
}

/**
 * Derives a per-vault relay authentication bearer token without exposing the vault encryption key.
 */
export function deriveVaultAuthToken(vault: VaultKeyBundle): string {
  return bytesToHex(deriveSubKey(vault.vaultKeyHex, `tracker-relay-auth-v1:${vault.vaultId}`));
}

export function createPairingRequest(identity: DeviceIdentity): PairingRequest {
  const { deviceId, exchangePublicKeyHex, signingPublicKeyHex } = identity;
  return { version: 1, deviceId, exchangePublicKeyHex, signingPublicKeyHex };
}

export function computeComparisonCode(inviter: PairingRequest, joiner: PairingRequest, vaultId: string): string {
  const participants = [inviter, joiner].map((device) => {
    if (
      device?.version !== 1 || typeof device.deviceId !== 'string' || !device.deviceId ||
      !/^[0-9a-f]{64}$/i.test(device.exchangePublicKeyHex) ||
      !/^[0-9a-f]{64}$/i.test(device.signingPublicKeyHex)
    ) {
      throw new Error('Pairing requires a valid device ID and public exchange and signing keys.');
    }
    return [device.deviceId, device.exchangePublicKeyHex, device.signingPublicKeyHex];
  });
  if (inviter.deviceId === joiner.deviceId || typeof vaultId !== 'string' || !vaultId) {
    throw new Error('Pairing requires two different devices and a vault ID.');
  }
  const hash = sha256(utf8fromString(JSON.stringify(['tracker-sas-v1', vaultId, participants])));
  const num = ((hash[0]! << 24) | (hash[1]! << 16) | (hash[2]! << 8) | hash[3]!) >>> 0;
  return String(num % 1_000_000).padStart(6, '0');
}

export function createPairingOffer(
  inviter: DeviceIdentity,
  joiner: PairingRequest,
  vaultId: string,
): PairingOffer {
  const inviterRequest = createPairingRequest(inviter);
  return {
    version: 1,
    vaultId,
    inviter: inviterRequest,
    comparisonCode: computeComparisonCode(inviterRequest, joiner, vaultId),
  };
}

export function checkPairingOffer(offer: PairingOffer, joiner: PairingRequest): string {
  if (offer?.version !== 1) throw new Error('Invalid pairing offer.');
  const code = computeComparisonCode(offer.inviter, joiner, offer.vaultId);
  if (offer.comparisonCode !== code) throw new Error('The pairing offer does not match this device.');
  return code;
}

function requirePairingConfirmation(expectedCode: string, confirmedCode: string): void {
  if (confirmedCode.trim() !== expectedCode) {
    throw new Error('Compare the code on both devices and enter the matching six-digit code.');
  }
}

export function createEncryptedKeyTransfer(
  inviter: DeviceIdentity,
  joiner: PairingRequest,
  confirmedCode: string,
  vault: VaultKeyBundle,
  random: SecureRandomBytes = randomBytes,
): { transfer: EncryptedKeyTransfer; updatedVault: VaultKeyBundle } {
  requirePairingConfirmation(createPairingOffer(inviter, joiner, vault.vaultId).comparisonCode, confirmedCode);
  const { deviceId: joinerDeviceId, exchangePublicKeyHex, signingPublicKeyHex } = joiner;
  let updatedVault = approveDevice(vault, inviter.deviceId, inviter.signingPublicKeyHex);
  updatedVault = approveDevice(updatedVault, joinerDeviceId, signingPublicKeyHex);

  const ephPriv = random(32);
  const ephPub = x25519.getPublicKey(ephPriv);
  const shared = x25519.getSharedSecret(ephPriv, hexToBytes(exchangePublicKeyHex));
  const transferKey = hkdf(
    sha256,
    shared,
    undefined,
    utf8fromString(`tracker-key-transfer-v1:${inviter.deviceId}:${joinerDeviceId}`),
    32,
  );
  const nonce = random(24);
  const aad = utf8fromString(`${inviter.deviceId}:${joinerDeviceId}:${updatedVault.vaultId}`);
  const plaintext = utf8fromString(JSON.stringify(updatedVault));
  const ciphertext = xchacha20poly1305(transferKey, nonce, aad).encrypt(plaintext);
  const sigInput = sha256(
    utf8fromString(
      `${inviter.deviceId}:${joinerDeviceId}:${bytesToHex(ephPub)}:${bytesToHex(nonce)}:${bytesToHex(ciphertext)}`,
    ),
  );
  const signature = ed25519.sign(sigInput, hexToBytes(inviter.signingPrivateKeyHex));

  return {
    updatedVault,
    transfer: {
      version: 1,
      fromDeviceId: inviter.deviceId,
      toDeviceId: joinerDeviceId,
      ephemeralPublicKeyHex: bytesToHex(ephPub),
      nonceHex: bytesToHex(nonce),
      ciphertextHex: bytesToHex(ciphertext),
      signatureHex: bytesToHex(signature),
    },
  };
}

export function openEncryptedKeyTransfer(
  joiner: DeviceIdentity,
  offer: PairingOffer,
  confirmedCode: string,
  transfer: EncryptedKeyTransfer,
): VaultKeyBundle {
  requirePairingConfirmation(checkPairingOffer(offer, createPairingRequest(joiner)), confirmedCode);
  if (transfer?.version !== 1 || transfer.fromDeviceId !== offer.inviter.deviceId || transfer.toDeviceId !== joiner.deviceId) {
    throw new Error('The key transfer does not match this pairing.');
  }
  const sigInput = sha256(
    utf8fromString(
      `${transfer.fromDeviceId}:${transfer.toDeviceId}:${transfer.ephemeralPublicKeyHex}:${transfer.nonceHex}:${transfer.ciphertextHex}`,
    ),
  );
  const valid = ed25519.verify(
    hexToBytes(transfer.signatureHex),
    sigInput,
    hexToBytes(offer.inviter.signingPublicKeyHex),
  );
  if (!valid) {
    throw new Error('Invalid key-transfer signature: pairing rejected.');
  }

  const shared = x25519.getSharedSecret(
    hexToBytes(joiner.exchangePrivateKeyHex),
    hexToBytes(transfer.ephemeralPublicKeyHex),
  );
  const transferKey = hkdf(
    sha256,
    shared,
    undefined,
    utf8fromString(`tracker-key-transfer-v1:${transfer.fromDeviceId}:${joiner.deviceId}`),
    32,
  );
  const aad = utf8fromString(`${transfer.fromDeviceId}:${joiner.deviceId}:${offer.vaultId}`);
  const plaintext = xchacha20poly1305(
    transferKey,
    hexToBytes(transfer.nonceHex),
    aad,
  ).decrypt(hexToBytes(transfer.ciphertextHex));
  const bundle = JSON.parse(utf8toString(plaintext)) as VaultKeyBundle;
  if (bundle.vaultId !== offer.vaultId || bundle.approvedDevices[joiner.deviceId] !== joiner.signingPublicKeyHex) {
    throw new Error('The transferred vault does not approve this device.');
  }
  return bundle;
}

export function encryptOpEnvelope(
  op: OpEnvelope,
  vault: VaultKeyBundle,
  sender: DeviceIdentity,
  restoreCert?: RestoreInheritCertificate,
  random: SecureRandomBytes = randomBytes,
): EncryptedOpEnvelope {
  if (op.deviceId !== sender.deviceId) {
    throw new Error(`Op deviceId ${op.deviceId} does not match sender ${sender.deviceId}`);
  }
  const opKey = deriveSubKey(vault.vaultKeyHex, `tracker-op-v1:${vault.vaultId}:${vault.keyVersion}`);
  const nonce = random(24);
  const aad = utf8fromString(`${vault.vaultId}:${vault.keyVersion}:${op.opId}:${sender.deviceId}:${op.hlc}`);
  const ciphertext = xchacha20poly1305(opKey, nonce, aad).encrypt(
    utf8fromString(JSON.stringify(op)),
  );
  const sigHash = sha256(
    utf8fromString(
      `${vault.vaultId}:${op.opId}:${sender.deviceId}:${op.hlc}:${bytesToHex(nonce)}:${bytesToHex(ciphertext)}`,
    ),
  );
  const signature = ed25519.sign(sigHash, hexToBytes(sender.signingPrivateKeyHex));

  const env: EncryptedOpEnvelope = {
    version: 1,
    vaultId: vault.vaultId,
    keyVersion: vault.keyVersion,
    opId: op.opId,
    deviceId: sender.deviceId,
    hlc: op.hlc,
    nonceHex: bytesToHex(nonce),
    ciphertextHex: bytesToHex(ciphertext),
    signatureHex: bytesToHex(signature),
  };
  if (restoreCert) {
    env.restoreCert = restoreCert;
  }
  return env;
}

export function decryptOpEnvelope(
  encrypted: EncryptedOpEnvelope,
  vault: VaultKeyBundle,
): OpEnvelope {
  if (encrypted.vaultId !== vault.vaultId) {
    throw new Error(`Vault ID mismatch: expected ${vault.vaultId}, got ${encrypted.vaultId}`);
  }
  if (vault.revokedDeviceIds.includes(encrypted.deviceId)) {
    throw new Error(`Device ${encrypted.deviceId} is revoked; rejecting op ${encrypted.opId}`);
  }

  const approvedPublicKeyHex = getVaultDeviceSigningKey(vault, encrypted.deviceId, encrypted.restoreCert);
  if (!approvedPublicKeyHex) {
    throw new Error(`Device ${encrypted.deviceId} is not in vault approvedDevices; rejecting op ${encrypted.opId}`);
  }

  const sigHash = sha256(
    utf8fromString(
      `${encrypted.vaultId}:${encrypted.opId}:${encrypted.deviceId}:${encrypted.hlc}:${encrypted.nonceHex}:${encrypted.ciphertextHex}`,
    ),
  );
  const ok = ed25519.verify(
    hexToBytes(encrypted.signatureHex),
    sigHash,
    hexToBytes(approvedPublicKeyHex),
  );
  if (!ok) {
    throw new Error(`Invalid signature on encrypted op ${encrypted.opId}`);
  }

  const opKey = deriveSubKey(vault.vaultKeyHex, `tracker-op-v1:${vault.vaultId}:${encrypted.keyVersion}`);
  const aad = utf8fromString(
    `${encrypted.vaultId}:${encrypted.keyVersion}:${encrypted.opId}:${encrypted.deviceId}:${encrypted.hlc}`,
  );
  const plaintext = xchacha20poly1305(
    opKey,
    hexToBytes(encrypted.nonceHex),
    aad,
  ).decrypt(hexToBytes(encrypted.ciphertextHex));
  const op = JSON.parse(utf8toString(plaintext)) as OpEnvelope;
  if (op.opId !== encrypted.opId || op.deviceId !== encrypted.deviceId || op.hlc !== encrypted.hlc) {
    throw new Error(`Envelope header mismatch for op ${encrypted.opId}`);
  }
  if (op.payload.type === 'recover_operation' && (
    encrypted.restoreCert?.newDeviceId !== op.deviceId ||
    encrypted.restoreCert.newDeviceSigningPublicKeyHex !== approvedPublicKeyHex ||
    !verifyRestoreInheritCertificate(encrypted.restoreCert, vault)
  )) {
    throw new Error(`A recovery certificate matching the sender is required for op ${encrypted.opId}`);
  }
  return op;
}

export function revokeDevice(vault: VaultKeyBundle, deviceId: string): VaultKeyBundle {
  const nextApproved = { ...vault.approvedDevices };
  delete nextApproved[deviceId];
  return {
    ...vault,
    approvedDevices: nextApproved,
    revokedDeviceIds: vault.revokedDeviceIds.includes(deviceId)
      ? vault.revokedDeviceIds
      : [...vault.revokedDeviceIds, deviceId],
  };
}

export interface BackupContents {
  vault: VaultKeyBundle;
  ops: OpEnvelope[];
}

export function exportEncryptedBackup(
  contents: BackupContents,
  passphrase: string,
  kdfWorkFactor = 16384,
  random: SecureRandomBytes = randomBytes,
): EncryptedBackupFile {
  if (!passphrase || passphrase.length < 6) {
    throw new Error('Backup passphrase must be at least 6 characters.');
  }
  const salt = random(16);
  const key = scrypt(utf8fromStringLoose(passphrase), salt, { N: kdfWorkFactor, r: 8, p: 1, dkLen: 32 });
  const nonce = random(24);
  const aad = utf8fromString(`tracker-e2ee-backup:v1:${contents.vault.vaultId}`);
  const plaintext = utf8fromString(JSON.stringify(contents));
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);

  return {
    format: 'tracker-e2ee-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    vaultId: contents.vault.vaultId,
    kdf: {
      algorithm: 'scrypt',
      saltHex: bytesToHex(salt),
      N: kdfWorkFactor,
      r: 8,
      p: 1,
    },
    nonceHex: bytesToHex(nonce),
    ciphertextHex: bytesToHex(ciphertext),
  };
}

export function restoreEncryptedBackup(
  backup: EncryptedBackupFile,
  passphrase: string,
): BackupContents {
  if (backup.format !== 'tracker-e2ee-backup' || backup.version !== 1) {
    throw new Error(`Unsupported backup format/version: ${backup.format}@${backup.version}`);
  }
  const key = scrypt(utf8fromStringLoose(passphrase), hexToBytes(backup.kdf.saltHex), {
    N: backup.kdf.N,
    r: backup.kdf.r,
    p: backup.kdf.p,
    dkLen: 32,
  });
  const aad = utf8fromString(`tracker-e2ee-backup:v1:${backup.vaultId}`);
  const plaintext = xchacha20poly1305(
    key,
    hexToBytes(backup.nonceHex),
    aad,
  ).decrypt(hexToBytes(backup.ciphertextHex));
  return JSON.parse(utf8toString(plaintext)) as BackupContents;
}
