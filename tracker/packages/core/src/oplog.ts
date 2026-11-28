import { createInitialState, mergeChannelSubscription, restoreChannelLanguage, setChannelLanguage } from './engine.ts';
import { mergeEvidenceMetadata } from './evidence.ts';
import { mergeVideoMetadataSnapshot } from './metadata.ts';
import type {
  ChannelConfig,
  ChannelSubscription,
  DateResolution,
  DeviceEditConflict,
  EvidenceRecord,
  Goal,
  ImportBatchRecord,
  Milestone,
  TrackerSettings,
  TrackerState,
  VideoMetadataSnapshot,
  VideoUserOverrides,
} from './types.ts';

export interface HlcTimestamp {
  ms: number;
  counter: number;
  deviceId: string;
}

export function formatHlc(hlc: HlcTimestamp): string {
  const msStr = String(hlc.ms).padStart(15, '0');
  const cntStr = String(hlc.counter).padStart(6, '0');
  return `${msStr}:${cntStr}:${hlc.deviceId}`;
}

export function parseHlc(raw: string): HlcTimestamp {
  const [msPart, cntPart, ...rest] = raw.split(':');
  return {
    ms: Number(msPart),
    counter: Number(cntPart),
    deviceId: rest.join(':'),
  };
}

export function compareHlc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class HlcClock {
  private lastMs = 0;
  private counter = 0;

  constructor(public readonly deviceId: string) {}

  tick(nowMs = Date.now()): string {
    if (nowMs > this.lastMs) {
      this.lastMs = nowMs;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return formatHlc({ ms: this.lastMs, counter: this.counter, deviceId: this.deviceId });
  }

  receive(remoteHlcStr: string, nowMs = Date.now()): string {
    const remote = parseHlc(remoteHlcStr);
    const maxMs = Math.max(this.lastMs, remote.ms, nowMs);
    if (maxMs === this.lastMs && maxMs === remote.ms) {
      this.counter = Math.max(this.counter, remote.counter) + 1;
    } else if (maxMs === this.lastMs) {
      this.counter += 1;
    } else if (maxMs === remote.ms) {
      this.counter = remote.counter + 1;
    } else {
      this.counter = 0;
    }
    this.lastMs = maxMs;
    return formatHlc({ ms: this.lastMs, counter: this.counter, deviceId: this.deviceId });
  }
}

type TrackerEdit =
  | { type: 'add_evidence'; evidence: EvidenceRecord }
  | { type: 'enrich_video_metadata'; videoId: string; metadata: VideoMetadataSnapshot }
  | { type: 'record_import_batch'; batch: ImportBatchRecord }
  | { type: 'set_video_language'; videoId: string; language: string | null; baseHlc?: string }
  | { type: 'set_video_duration'; videoId: string; durationSeconds: number | null; baseHlc?: string }
  | { type: 'set_video_excluded'; videoId: string; excluded: boolean; tombstone: true; baseHlc?: string }
  | { type: 'set_video_date_resolution'; videoId: string; resolution: DateResolution | null; baseHlc?: string }
  | { type: 'set_channel_language'; channel: ChannelConfig; applyToExisting: boolean; baseHlc?: string }
  | { type: 'upsert_channel_subscription'; subscription: ChannelSubscription }
  | {
      type: 'restore_channel_language';
      channelId: string;
      channel: ChannelConfig | null;
      assignments: Record<string, string | null>;
      appliedChannelTitle?: string;
      baseHlc?: string;
    }
  | { type: 'update_settings'; patch: Partial<TrackerSettings>; baseHlc?: string }
  | { type: 'upsert_goal'; goal: Goal }
  | { type: 'upsert_milestone'; milestone: Milestone }
  | { type: 'resolve_device_conflict'; conflictId: string; chosenValue: unknown }
  | {
      type: 'device_restore_inherit';
      newDeviceId: string;
      newDeviceSigningPublicKeyHex: string;
      inheritedAt: string;
      recoverySignatureHex: string;
      note?: string;
    };

type RecoveredOperation = Omit<OpEnvelope, 'payload'> & { payload: TrackerEdit };

export type OpPayload = TrackerEdit | { type: 'recover_operation'; operation: RecoveredOperation };

export interface OpEnvelope {
  opId: string;
  deviceId: string;
  hlc: string;
  payload: OpPayload;
}

export function materializeOpLog(ops: OpEnvelope[], deviceId = 'local-device'): TrackerState {
  return replayOpLog(ops, deviceId).state;
}

export function logicalOperations(ops: OpEnvelope[]): RecoveredOperation[] {
  const originals = new Map<string, RecoveredOperation>();
  const recovered = new Map<string, { operation: RecoveredOperation; carrier: OpEnvelope }>();
  for (const op of ops) {
    const { payload } = op;
    if (payload.type === 'recover_operation') {
      const { operation } = payload;
      const previous = recovered.get(operation.opId);
      if (!previous || compareOpOrder(op, previous.carrier) < 0) {
        recovered.set(operation.opId, { operation, carrier: op });
      }
    } else if (!originals.has(op.opId)) {
      originals.set(op.opId, { ...op, payload });
    }
  }
  for (const [id, { operation }] of recovered) {
    if (!originals.has(id)) originals.set(id, operation);
  }
  return [...originals.values()];
}

function compareOpOrder(a: OpEnvelope, b: OpEnvelope): number {
  return compareHlc(a.hlc, b.hlc) || compareHlc(a.opId, b.opId);
}

/**
 * Deterministic op-log materializer.
 *
 * Key invariants:
 * - Evidence records are idempotent by content-addressed `evidence.id`.
 * - Exclusions carry explicit tombstones so delayed peers do not resurrect excluded items.
 * - Concurrent edits to the same field from different devices (where neither saw the
 *   other's HLC via `baseHlc`) are preserved as inspectable `DeviceEditConflict` items,
 *   separate from evidence-date conflicts.
 * - Conflict IDs are scoped to the specific conflicting write epoch so resolving an
 *   earlier conflict never hides a later independent conflict on the same field.
 */
function replayOpLog(ops: OpEnvelope[], deviceId = 'local-device') {
  const sorted = logicalOperations(ops).sort(compareOpOrder);

  let state = createInitialState(deviceId);
  const fieldWriters = new Map<
    string,
    { opId: string; deviceId: string; hlc: string; value: unknown }
  >();
  // Active unresolved conflict per field key (cleared when resolved so future conflicts get fresh IDs)
  const activeConflictByField = new Map<string, DeviceEditConflict>();
  const allConflictsById = new Map<string, DeviceEditConflict>();

  const trackFieldWrite = (
    entityType: DeviceEditConflict['entityType'],
    entityId: string,
    field: string,
    op: OpEnvelope,
    value: unknown,
    baseHlc?: string,
  ) => {
    const key = `${entityType}:${entityId}:${field}`;
    const prev = fieldWriters.get(key);
    if (
      prev &&
      prev.deviceId !== op.deviceId &&
      JSON.stringify(prev.value) !== JSON.stringify(value) &&
      (!baseHlc || compareHlc(baseHlc, prev.hlc) < 0)
    ) {
      const active = activeConflictByField.get(key);
      if (active && !active.resolved) {
        active.values.push({ opId: op.opId, deviceId: op.deviceId, hlc: op.hlc, value });
      } else {
        const conflictId = `devconflict:${key}:${prev.opId}:${op.opId}`;
        const created: DeviceEditConflict = {
          id: conflictId,
          entityType,
          entityId,
          field,
          values: [
            { opId: prev.opId, deviceId: prev.deviceId, hlc: prev.hlc, value: prev.value },
            { opId: op.opId, deviceId: op.deviceId, hlc: op.hlc, value },
          ],
          resolved: false,
        };
        activeConflictByField.set(key, created);
        allConflictsById.set(conflictId, created);
      }
    }
    fieldWriters.set(key, { opId: op.opId, deviceId: op.deviceId, hlc: op.hlc, value });
  };

  const ensureOverride = (videoId: string): VideoUserOverrides => {
    if (!state.videoOverrides[videoId]) {
      state.videoOverrides[videoId] = {
        videoId,
        languageOverridden: false,
        excluded: false,
      };
    }
    return state.videoOverrides[videoId]!;
  };

  let nextOrder = 1;

  for (const op of sorted) {
    const p = op.payload;
    switch (p.type) {
      case 'add_evidence': {
        const existing = state.evidenceById[p.evidence.id];
        state.evidenceById[p.evidence.id] = existing
          ? mergeEvidenceMetadata(existing, p.evidence.metadata)
          : {
            ...p.evidence,
            importOrder: nextOrder++,
          };
        break;
      }
      case 'enrich_video_metadata': {
        state.videoMetadata ??= {};
        state.videoMetadata[p.videoId] = mergeVideoMetadataSnapshot(
          state.videoMetadata[p.videoId],
          p.metadata,
          p.videoId,
        );
        break;
      }
      case 'record_import_batch': {
        if (!state.importBatches.some((b) => b.id === p.batch.id)) {
          state.importBatches.push(p.batch);
        }
        break;
      }
      case 'set_video_language': {
        const ov = ensureOverride(p.videoId);
        trackFieldWrite('video', p.videoId, 'language', op, p.language, p.baseHlc);
        if (p.language === null) {
          delete ov.language;
          ov.languageOverridden = false;
        } else {
          ov.language = p.language;
          ov.languageOverridden = true;
        }
        break;
      }
      case 'set_video_duration': {
        const ov = ensureOverride(p.videoId);
        trackFieldWrite('video', p.videoId, 'creditedDurationSeconds', op, p.durationSeconds, p.baseHlc);
        if (p.durationSeconds === null) {
          delete ov.creditedDurationSeconds;
        } else {
          ov.creditedDurationSeconds = p.durationSeconds;
        }
        break;
      }
      case 'set_video_excluded': {
        const ov = ensureOverride(p.videoId);
        trackFieldWrite('video', p.videoId, 'excluded', op, p.excluded, p.baseHlc);
        ov.excluded = p.excluded;
        ov.excludedAt = p.excluded ? new Date(parseHlc(op.hlc).ms).toISOString() : undefined;
        break;
      }
      case 'set_video_date_resolution': {
        const ov = ensureOverride(p.videoId);
        trackFieldWrite('video', p.videoId, 'dateResolution', op, p.resolution?.resolvedDay ?? null, p.baseHlc);
        if (p.resolution === null) {
          delete ov.dateResolution;
          delete ov.manualDay;
        } else {
          ov.dateResolution = p.resolution;
          ov.manualDay = p.resolution.resolvedDay;
        }
        break;
      }
      case 'set_channel_language': {
        trackFieldWrite('channel', p.channel.channelId, 'language', op, p.channel.language, p.baseHlc);
        state = setChannelLanguage(state, p.channel, p.applyToExisting);
        break;
      }
      case 'upsert_channel_subscription': {
        const { subscription } = p;
        const { channelId } = subscription;
        const existing = Object.hasOwn(state.channels, channelId) ? state.channels[channelId] : undefined;
        state.channels = {
          ...state.channels,
          [channelId]: mergeChannelSubscription(subscription, existing),
        };
        break;
      }
      case 'restore_channel_language': {
        trackFieldWrite('channel', p.channelId, 'language', op, p.channel?.language ?? null, p.baseHlc);
        state = restoreChannelLanguage(state, p.channelId, p.channel, p.assignments, p.appliedChannelTitle);
        break;
      }
      case 'update_settings': {
        state.settings = { ...state.settings, ...p.patch };
        break;
      }
      case 'upsert_goal': {
        state.goals = [...state.goals.filter((g) => g.id !== p.goal.id), p.goal];
        break;
      }
      case 'upsert_milestone': {
        state.milestones = [...state.milestones.filter((m) => m.id !== p.milestone.id), p.milestone];
        break;
      }
      case 'resolve_device_conflict': {
        const conflict = allConflictsById.get(p.conflictId);
        if (conflict) {
          conflict.resolved = true;
          const fieldKey = `${conflict.entityType}:${conflict.entityId}:${conflict.field}`;
          if (activeConflictByField.get(fieldKey)?.id === conflict.id) {
            activeConflictByField.delete(fieldKey);
          }
          // Update writer baseline to this resolution op so subsequent edits aren't falsely flagged
          fieldWriters.set(fieldKey, {
            opId: op.opId,
            deviceId: op.deviceId,
            hlc: op.hlc,
            value: p.chosenValue,
          });

          if (conflict.entityType === 'video') {
            const ov = ensureOverride(conflict.entityId);
            if (conflict.field === 'language') {
              if (typeof p.chosenValue === 'string') {
                ov.language = p.chosenValue;
                ov.languageOverridden = true;
              } else if (p.chosenValue === null) {
                delete ov.language;
                ov.languageOverridden = false;
              }
            } else if (conflict.field === 'creditedDurationSeconds') {
              if (typeof p.chosenValue === 'number') {
                ov.creditedDurationSeconds = p.chosenValue;
              } else if (p.chosenValue === null) {
                delete ov.creditedDurationSeconds;
              }
            } else if (conflict.field === 'excluded' && typeof p.chosenValue === 'boolean') {
              ov.excluded = p.chosenValue;
              ov.excludedAt = p.chosenValue ? new Date(parseHlc(op.hlc).ms).toISOString() : undefined;
            } else if (conflict.field === 'dateResolution') {
              const resolvedDay = typeof p.chosenValue === 'string' ? p.chosenValue : null;
              ov.manualDay = resolvedDay;
              ov.dateResolution = {
                resolvedDay,
                mode: 'manual',
                resolvedAt: new Date(parseHlc(op.hlc).ms).toISOString(),
                evidenceIdsAtResolution: Object.values(state.evidenceById)
                  .filter((e) => e.videoId === conflict.entityId)
                  .map((e) => e.id),
              };
            }
          } else if (conflict.entityType === 'channel' && conflict.field === 'language') {
            if (p.chosenValue === null) {
              delete state.channels[conflict.entityId];
            } else if (typeof p.chosenValue === 'string') {
              const prevCh = state.channels[conflict.entityId];
              state.channels[conflict.entityId] = {
                channelId: conflict.entityId,
                channelTitle: prevCh?.channelTitle,
                language: p.chosenValue,
                updatedAt: new Date(parseHlc(op.hlc).ms).toISOString(),
              };
            }
          }
        }
        break;
      }
      case 'device_restore_inherit': {
        state.notifications.push({
          id: `notif:${op.opId}`,
          kind: 'device_restore_inherit',
          deviceId: p.newDeviceId,
          occurredAt: p.inheritedAt,
          message:
            p.note ??
            `Device ${p.newDeviceId} restored from encrypted backup and inherited this vault.`,
        });
        break;
      }
    }
  }

  state.nextImportOrder = nextOrder;
  state.deviceConflicts = [...allConflictsById.values()];
  return { state, fieldWriters };
}

export function advanceClockFromOps(clock: HlcClock, ops: OpEnvelope[]): void {
  for (const op of ops) {
    clock.receive(op.hlc);
  }
}

export function getLatestFieldHlc(
  ops: OpEnvelope[],
  entityType: 'video' | 'channel',
  entityId: string,
  field: 'language' | 'creditedDurationSeconds' | 'excluded' | 'dateResolution',
): string | undefined {
  if (ops.some(({ payload }) => payload.type === 'resolve_device_conflict' || payload.type === 'recover_operation')) {
    return replayOpLog(ops).fieldWriters.get(`${entityType}:${entityId}:${field}`)?.hlc;
  }
  let latest: string | undefined;
  for (const op of ops) {
    const p = op.payload;
    let matches = false;
    if (entityType === 'video') {
      if (field === 'language' && p.type === 'set_video_language' && p.videoId === entityId) matches = true;
      if (field === 'creditedDurationSeconds' && p.type === 'set_video_duration' && p.videoId === entityId) matches = true;
      if (field === 'excluded' && p.type === 'set_video_excluded' && p.videoId === entityId) matches = true;
      if (field === 'dateResolution' && p.type === 'set_video_date_resolution' && p.videoId === entityId) matches = true;
    } else if (entityType === 'channel') {
      if (field === 'language' && p.type === 'set_channel_language' && p.channel.channelId === entityId) matches = true;
      if (field === 'language' && p.type === 'restore_channel_language' && p.channelId === entityId) matches = true;
    }
    if (matches && (!latest || compareHlc(op.hlc, latest) > 0)) {
      latest = op.hlc;
    }
  }
  return latest;
}

export function mergeOpLogs(localOps: OpEnvelope[], remoteOps: OpEnvelope[]): OpEnvelope[] {
  const byId = new Map<string, OpEnvelope>();
  for (const op of localOps) byId.set(op.opId, op);
  for (const op of remoteOps) {
    if (!byId.has(op.opId)) byId.set(op.opId, op);
  }
  return [...byId.values()].sort(compareOpOrder);
}
