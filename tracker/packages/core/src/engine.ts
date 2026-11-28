import structuredClone from '@ungap/structured-clone';
import { getLatestFieldHlc, type HlcClock, type OpEnvelope } from './oplog.ts';
import { createQualificationEvaluator, evaluateQualificationRule, positiveEventTypesInRule } from './qualification.ts';
import { daysBetween, formatDayInTimeZone, formatMonthFromDay, isCalendarDay, maxDaySpread, validateTimeZone } from './time.ts';
import type {
  ChannelConfig,
  ChannelLanguageUndo,
  ChannelSubscription,
  CompetingDateCandidate,
  ConflictResolutionPolicy,
  CountingStatus,
  DateConflictInfo,
  DateKind,
  DeviceEditConflict,
  EvidenceEventType,
  EvidenceRecord,
  Goal,
  LanguageTotals,
  LibraryFilter,
  LibraryItem,
  Milestone,
  QualificationRule,
  TotalsReport,
  TrackerState,
  UndoAction,
  VideoAvailability,
  VideoUserOverrides,
} from './types.ts';

export const DEFAULT_QUALIFICATION_RULE: QualificationRule = {
  // By default, watch history, like alone, or dedicated playlist addition alone qualifies.
  // Dislike is intentionally NOT qualifying by default (evidence-only unless enabled by user).
  clauses: [['watch_history'], ['like'], ['playlist_addition']],
};

export function createInitialState(deviceId = 'local-device'): TrackerState {
  return {
    deviceId,
    nextImportOrder: 1,
    settings: {
      trackingMode: 'both',
      trackedLanguages: [],
      timeZone: 'UTC',
      qualificationRule: structuredClone(DEFAULT_QUALIFICATION_RULE),
      conflictPolicy: 'review_queue',
      conflictSpreadDays: 1,
    },
    channels: {},
    evidenceById: {},
    videoMetadata: {},
    videoOverrides: {},
    importBatches: [],
    goals: [],
    milestones: [],
    deviceConflicts: [],
    notifications: [],
    syncStatus: {
      mode: 'local_only',
      requiresBothOnline: false,
      pendingChanges: 0,
    },
    undoStack: [],
  };
}

function pushUndo(state: TrackerState, label: string, action: UndoAction): TrackerState {
  const entry = {
    id: `undo-${Date.now()}-${state.undoStack.length}`,
    label,
    timestamp: new Date().toISOString(),
    action: structuredClone(action),
  };
  return {
    ...state,
    undoStack: [...state.undoStack.slice(-49), entry],
  };
}

/**
 * Reverts ONLY the targeted mutation from the undo stack without disturbing
 * imports or unrelated edits made after that mutation.
 * When `clock` is supplied, also returns compensating OpEnvelopes so the undo
 * propagates as a new edit to paired devices.
 */
export function undoLastChange(
  state: TrackerState,
  clock?: HlcClock,
  ops: OpEnvelope[] = [],
): { state: TrackerState; undoneLabel: string | null; compensatingOps: OpEnvelope[] } {
  if (state.undoStack.length === 0) {
    return { state, undoneLabel: null, compensatingOps: [] };
  }
  const nextStack = state.undoStack.slice(0, -1);
  const last = state.undoStack[state.undoStack.length - 1]!;
  const action = last.action;
  const compensatingOps: OpEnvelope[] = [];

  const emitOp = (payload: OpEnvelope['payload']) => {
    if (!clock) return;
    const hlc = clock.tick();
    compensatingOps.push({
      opId: `undo-op-${hlc}-${compensatingOps.length}`,
      deviceId: clock.deviceId,
      hlc,
      payload,
    });
  };

  let nextState: TrackerState = { ...state, undoStack: nextStack };

  switch (action.kind) {
    case 'video_override': {
      const nextOverrides = { ...state.videoOverrides };
      const current = nextOverrides[action.videoId]
        ? structuredClone(nextOverrides[action.videoId]!)
        : { videoId: action.videoId, languageOverridden: false, excluded: false };
      const prev = action.previousOverride;

      // Revert ONLY the specific field that was edited so unrelated peer edits stay intact.
      if (action.field === 'language') {
        if (prev?.languageOverridden && prev.language) {
          current.language = prev.language;
          current.languageOverridden = true;
        } else {
          delete current.language;
          current.languageOverridden = false;
        }
        emitOp({
          type: 'set_video_language',
          videoId: action.videoId,
          language: prev?.languageOverridden ? (prev.language ?? null) : null,
          baseHlc: getLatestFieldHlc(ops, 'video', action.videoId, 'language'),
        });
      } else if (action.field === 'duration') {
        if (prev?.creditedDurationSeconds !== undefined) {
          current.creditedDurationSeconds = prev.creditedDurationSeconds;
        } else {
          delete current.creditedDurationSeconds;
        }
        emitOp({
          type: 'set_video_duration',
          videoId: action.videoId,
          durationSeconds: prev?.creditedDurationSeconds ?? null,
          baseHlc: getLatestFieldHlc(ops, 'video', action.videoId, 'creditedDurationSeconds'),
        });
      } else if (action.field === 'excluded') {
        current.excluded = Boolean(prev?.excluded);
        current.excludedAt = prev?.excludedAt;
        emitOp({
          type: 'set_video_excluded',
          videoId: action.videoId,
          excluded: Boolean(prev?.excluded),
          tombstone: true,
          baseHlc: getLatestFieldHlc(ops, 'video', action.videoId, 'excluded'),
        });
      } else if (action.field === 'dateResolution') {
        if (prev?.dateResolution) {
          current.dateResolution = structuredClone(prev.dateResolution);
          current.manualDay = prev.manualDay;
        } else {
          delete current.dateResolution;
          delete current.manualDay;
        }
        emitOp({
          type: 'set_video_date_resolution',
          videoId: action.videoId,
          resolution: prev?.dateResolution ?? null,
          baseHlc: getLatestFieldHlc(ops, 'video', action.videoId, 'dateResolution'),
        });
      }

      nextOverrides[action.videoId] = current;
      nextState = { ...nextState, videoOverrides: nextOverrides };
      break;
    }
    case 'bulk_video_overrides': {
      const nextOverrides = { ...state.videoOverrides };
      for (const [videoId, prev] of Object.entries(action.previousOverrides)) {
        const current = {
          languageOverridden: false,
          excluded: false,
          ...nextOverrides[videoId],
          videoId,
        };
        current.dateResolution = prev?.dateResolution;
        current.manualDay = prev?.manualDay;
        nextOverrides[videoId] = current;
        emitOp({
          type: 'set_video_date_resolution',
          videoId,
          resolution: prev?.dateResolution ?? null,
          baseHlc: getLatestFieldHlc(ops, 'video', videoId, 'dateResolution'),
        });
      }
      nextState = { ...nextState, videoOverrides: nextOverrides };
      break;
    }
    case 'channel_language':
    case 'bulk_channel_languages': {
      const changes = action.kind === 'channel_language' ? [action] : action.changes;
      for (const { channelId, appliedChannelTitle, previousChannel, previousOverrides } of changes) {
        const channel = previousChannel ?? null;
        const assignments = Object.fromEntries(Object.entries(previousOverrides).map(
          ([videoId, previousOverride]) => [videoId, previousOverride?.assignedChannelLanguage ?? null],
        ));
        nextState = restoreChannelLanguage(nextState, channelId, channel, assignments, appliedChannelTitle);
        emitOp({
          type: 'restore_channel_language',
          channelId,
          channel,
          assignments,
          appliedChannelTitle,
          baseHlc: getLatestFieldHlc(ops, 'channel', channelId, 'language'),
        });
      }
      break;
    }
    case 'qualification_rule': {
      nextState = {
        ...nextState,
        settings: {
          ...nextState.settings,
          qualificationRule: structuredClone(action.previousRule),
        },
      };
      emitOp({
        type: 'update_settings',
        patch: { qualificationRule: structuredClone(action.previousRule) },
      });
      break;
    }
    case 'time_zone': {
      nextState = {
        ...nextState,
        settings: {
          ...nextState.settings,
          timeZone: action.previousTimeZone,
        },
      };
      emitOp({
        type: 'update_settings',
        patch: { timeZone: action.previousTimeZone },
      });
      break;
    }
  }

  return { state: nextState, undoneLabel: last.label, compensatingOps };
}

export function doesEvidenceQualify(
  evidence: EvidenceRecord[],
  rule: QualificationRule,
): boolean {
  return evaluateQualificationRule(evidence, rule).qualifies;
}

function isDateKindEligibleForEventTypes(
  dateKind: DateKind,
  positiveEventTypes: ReadonlySet<EvidenceEventType>,
): boolean {
  if (dateKind === 'video_published' || dateKind === 'unknown') return false;
  if (dateKind === 'recorded_watch') return true;
  if (dateKind === 'assumed_completion_like') return positiveEventTypes.has('like');
  if (dateKind === 'assumed_completion_dislike') return positiveEventTypes.has('dislike');
  if (dateKind === 'assumed_completion_playlist') return positiveEventTypes.has('playlist_addition');
  return false;
}

export function isDateKindEligible(dateKind: DateKind, rule: QualificationRule): boolean {
  return isDateKindEligibleForEventTypes(dateKind, positiveEventTypesInRule(rule));
}

function getLatestMetadata(evidenceInImportOrder: EvidenceRecord[]) {
  let title = '';
  let channelId: string | undefined;
  let channelTitle: string | undefined;
  let durationSeconds: number | null = null;
  let audioLanguage: string | undefined;
  let languageUncertain = false;
  let availability: VideoAvailability = 'available';

  for (const ev of evidenceInImportOrder) {
    const m = ev.metadata;
    if (!m) continue;
    if (m.title && m.title !== ev.videoId) title = m.title;
    if (m.channelId) channelId = m.channelId;
    if (m.channelTitle) channelTitle = m.channelTitle;
    if (typeof m.durationSeconds === 'number' && Number.isFinite(m.durationSeconds) && m.durationSeconds > 0) {
      durationSeconds = m.durationSeconds;
    }
    if (m.audioLanguage) {
      audioLanguage = m.audioLanguage;
      languageUncertain = Boolean(m.languageUncertain);
    } else if (!audioLanguage && m.languageUncertain) {
      languageUncertain = true;
    }
    if (m.availability && m.availability !== 'available') {
      if (availability === 'available') availability = m.availability;
    } else if (m.availability === 'available') {
      availability = 'available';
    }
  }
  return {
    title: title || evidenceInImportOrder[0]?.videoId || 'Unknown video',
    channelId,
    channelTitle,
    durationSeconds,
    audioLanguage,
    languageUncertain,
    availability,
  };
}

function buildCompetingCandidates(
  evidence: EvidenceRecord[],
  matchedPositiveEventTypes: ReadonlySet<EvidenceEventType>,
  timeZone: string,
): CompetingDateCandidate[] {
  const candidates: CompetingDateCandidate[] = [];
  for (const ev of evidence) {
    if (!ev.timestamp) continue;
    if (!isDateKindEligibleForEventTypes(ev.dateKind, matchedPositiveEventTypes)) continue;
    const day = formatDayInTimeZone(ev.timestamp, timeZone);
    candidates.push({
      evidenceId: ev.id,
      method: ev.method,
      eventType: ev.eventType,
      dateKind: ev.dateKind,
      day,
      timestamp: ev.timestamp,
      hasTimeZone: ev.hasTimeZone,
      importOrder: ev.importOrder,
      isAssumed: ev.dateKind !== 'recorded_watch',
    });
  }
  return candidates;
}

function pickAutomaticCandidate(
  candidates: CompetingDateCandidate[],
  policy: ConflictResolutionPolicy,
): CompetingDateCandidate | null {
  if (candidates.length === 0) return null;
  if (policy === 'review_queue') return null;

  if (policy === 'first_imported') {
    const sorted = [...candidates].sort((a, b) => a.importOrder - b.importOrder);
    if (sorted.length > 1 && sorted[0]!.importOrder === sorted[1]!.importOrder && sorted[0]!.day !== sorted[1]!.day) {
      return null; // Uncomparable import order -> review queue
    }
    return sorted[0]!;
  }

  if (policy === 'last_imported') {
    const sorted = [...candidates].sort((a, b) => b.importOrder - a.importOrder);
    if (sorted.length > 1 && sorted[0]!.importOrder === sorted[1]!.importOrder && sorted[0]!.day !== sorted[1]!.day) {
      return null;
    }
    return sorted[0]!;
  }

  if (policy === 'earliest_eligible_date') {
    // If any candidate lacks timezone info and dates are close, we cannot compare reliably.
    const anyUncertain = candidates.some((c) => !c.hasTimeZone);
    const sorted = [...candidates].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    if (anyUncertain && sorted.length > 1 && daysBetween(sorted[0]!.day, sorted[1]!.day) <= 1) {
      return null;
    }
    return sorted[0]!;
  }

  return null;
}

export function projectLibrary(state: TrackerState): LibraryItem[] {
  const byVideo = new Map<string, EvidenceRecord[]>();
  for (const ev of Object.values(state.evidenceById)) {
    const list = byVideo.get(ev.videoId);
    if (list) list.push(ev);
    else byVideo.set(ev.videoId, [ev]);
  }

  const deviceConflictsByVideo = new Map<string, DeviceEditConflict[]>();
  for (const c of state.deviceConflicts) {
    if (c.resolved || c.entityType !== 'video') continue;
    const list = deviceConflictsByVideo.get(c.entityId);
    if (list) list.push(c);
    else deviceConflictsByVideo.set(c.entityId, [c]);
  }

  const items: LibraryItem[] = [];
  const { timeZone, qualificationRule, conflictPolicy, conflictSpreadDays } = state.settings;
  const evaluateQualification = createQualificationEvaluator(qualificationRule);

  for (const [videoId, evidence] of byVideo.entries()) {
    const override: VideoUserOverrides | undefined = state.videoOverrides[videoId];
    const evidenceInImportOrder = evidence.length <= 1
      ? evidence
      : [...evidence].sort((a, b) => a.importOrder - b.importOrder);
    const evidenceMeta = getLatestMetadata(evidenceInImportOrder);
    const enriched = state.videoMetadata?.[videoId];
    const enrichedDuration =
      typeof enriched?.durationSeconds === 'number' &&
      Number.isFinite(enriched.durationSeconds) &&
      enriched.durationSeconds > 0
        ? enriched.durationSeconds
        : null;
    const meta = {
      title:
        evidenceMeta.title && evidenceMeta.title !== videoId
          ? evidenceMeta.title
          : enriched?.title && enriched.title !== videoId
            ? enriched.title
            : evidenceMeta.title,
      channelId: evidenceMeta.channelId ?? enriched?.channelId,
      channelTitle: evidenceMeta.channelTitle ?? enriched?.channelTitle,
      durationSeconds: evidenceMeta.durationSeconds ?? enrichedDuration,
      audioLanguage: evidenceMeta.audioLanguage ?? enriched?.audioLanguage,
      languageUncertain: evidenceMeta.audioLanguage
        ? evidenceMeta.languageUncertain
        : enriched?.audioLanguage
          ? Boolean(enriched.languageUncertain)
          : evidenceMeta.languageUncertain || Boolean(enriched?.languageUncertain),
      availability:
        enriched?.availability && enriched.availability !== 'available'
          ? enriched.availability
          : evidenceMeta.availability !== 'available'
            ? evidenceMeta.availability
            : enriched?.availability ?? evidenceMeta.availability,
      metadataSource: enriched?.metadataSource,
    };
    const channelLanguage = override?.assignedChannelLanguage ??
      (meta.channelId ? state.channels[meta.channelId]?.language : undefined);

    // Language resolution order:
    // 1. Per-video explicit override (never overwritten by channel change)
    // 2. Snapshot channel language (if channel changed with "future imports only")
    // 3. Current channel default
    // 4. Video metadata audioLanguage
    let language: string | null = null;
    let languageSource: LibraryItem['languageSource'] = 'unknown';
    let languageUncertain = false;

    if (override?.languageOverridden && override.language) {
      language = override.language;
      languageSource = 'video_override';
    } else if (channelLanguage) {
      language = channelLanguage;
      languageSource = 'channel_default';
    } else if (meta.audioLanguage) {
      language = meta.audioLanguage;
      languageSource = 'metadata';
      languageUncertain = meta.languageUncertain;
    } else {
      language = null;
      languageSource = 'unknown';
      languageUncertain = true;
    }

    // Duration resolution
    const estimatedDurationSeconds = meta.durationSeconds;
    const hasUserDuration =
      override?.creditedDurationSeconds !== undefined && override.creditedDurationSeconds !== null;
    const creditedDurationSeconds = hasUserDuration
      ? override!.creditedDurationSeconds!
      : estimatedDurationSeconds;
    const durationLabel: LibraryItem['durationLabel'] = hasUserDuration
      ? 'user_adjusted'
      : estimatedDurationSeconds !== null
        ? 'estimated_full_duration'
        : 'unavailable';

    const excluded = Boolean(override?.excluded);
    const { qualifies, matchedPositiveEventTypes } = evaluateQualification(evidence);
    const candidates = buildCompetingCandidates(evidence, matchedPositiveEventTypes, timeZone);

    let hasDateSpreadConflict = false;
    if (candidates.length > 1) {
      const uniqueDays = [...new Set(candidates.map((c) => c.day))];
      hasDateSpreadConflict = maxDaySpread(uniqueDays) > conflictSpreadDays;
    }

    let attributedDay: string | null = null;
    let dateLabel: LibraryItem['dateLabel'] = 'undated';
    let dateUncertain = false;
    let dateConflict: DateConflictInfo | undefined;
    let hasUnreviewedNewEvidence = false;
    let unreviewedNewEvidenceIds: string[] = [];

    const existingRes = override?.dateResolution;
    const savedDay = existingRes ? existingRes.resolvedDay : override?.manualDay;
    if (savedDay != null && !isCalendarDay(savedDay)) {
      dateUncertain = true;
    } else if (override?.manualDay != null && !existingRes) {
      attributedDay = override.manualDay;
      dateLabel = 'user_resolved';
    } else if (existingRes?.mode === 'manual') {
      // Manual resolution remains in effect even when later conflicting evidence arrives.
      attributedDay = existingRes.resolvedDay;
      dateLabel = existingRes.resolvedDay ? 'user_resolved' : 'undated';
      const seenAtRes = new Set(existingRes.evidenceIdsAtResolution);
      const newer = candidates.filter((c) => !seenAtRes.has(c.evidenceId));
      const newerConflicting = newer.filter(
        (c) => existingRes.resolvedDay !== null && daysBetween(c.day, existingRes.resolvedDay) > conflictSpreadDays,
      );
      if (newerConflicting.length > 0) {
        hasUnreviewedNewEvidence = true;
        unreviewedNewEvidenceIds = newerConflicting.map((c) => c.evidenceId);
      }
    } else if (existingRes?.mode === 'automatic') {
      // Automatic resolutions return to review by default when later evidence conflicts.
      const seenAtRes = new Set(existingRes.evidenceIdsAtResolution);
      const newer = candidates.filter((c) => !seenAtRes.has(c.evidenceId));
      const newerConflicts = newer.some(
        (c) => existingRes.resolvedDay !== null && daysBetween(c.day, existingRes.resolvedDay) > conflictSpreadDays,
      );
      if (newerConflicts) {
        attributedDay = null;
        dateLabel = 'pending_review';
        dateConflict = {
          videoId,
          candidates,
          reason: 'auto_reopened',
          newEvidenceIds: newer.map((c) => c.evidenceId),
        };
      } else {
        attributedDay = existingRes.resolvedDay;
        if (existingRes.resolvedDay) {
          const hasRecordedOnResolvedDay = candidates.some(
            (c) => c.day === existingRes.resolvedDay && !c.isAssumed,
          );
          dateLabel = hasRecordedOnResolvedDay ? 'recorded_watch' : 'assumed_completion';
        } else {
          dateLabel = 'undated';
        }
      }
    } else if (candidates.length === 0) {
      attributedDay = null;
      dateLabel = 'undated';
    } else if (!hasDateSpreadConflict) {
      // Prefer recorded watch over assumed completion when within acceptable 1-day spread
      const recorded = candidates
        .filter((c) => !c.isAssumed)
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      const chosen = recorded[0] ?? [...candidates].sort((a, b) => a.timestamp.localeCompare(b.timestamp))[0]!;
      attributedDay = chosen.day;
      dateLabel = chosen.isAssumed ? 'assumed_completion' : 'recorded_watch';
      dateUncertain = !chosen.hasTimeZone;
    } else {
      // Spread > conflictSpreadDays
      const autoWinner = pickAutomaticCandidate(candidates, conflictPolicy);
      if (autoWinner) {
        attributedDay = autoWinner.day;
        dateLabel = autoWinner.isAssumed ? 'assumed_completion' : 'recorded_watch';
        dateUncertain = !autoWinner.hasTimeZone;
      } else {
        attributedDay = null;
        dateLabel = 'pending_review';
        dateConflict = {
          videoId,
          candidates,
          reason: conflictPolicy === 'review_queue' ? 'spread_exceeds_one_day' : 'uncomparable_order_or_date',
        };
      }
    }

    // Determine whether this video is in tracking scope (channels / trackedLanguages)
    const { trackingMode, trackedLanguages } = state.settings;
    let inTrackingScope = true;
    if (trackingMode === 'channels') {
      inTrackingScope = Boolean(channelLanguage || override?.languageOverridden);
    } else if (trackingMode === 'languages' && trackedLanguages.length > 0) {
      inTrackingScope = language === null || trackedLanguages.includes(language);
    } else if (trackingMode === 'both' && trackedLanguages.length > 0) {
      const onTrackedChannel = Boolean(channelLanguage);
      inTrackingScope =
        onTrackedChannel || language === null || trackedLanguages.includes(language);
    }

    // Determine final counting status
    let status: CountingStatus;
    if (excluded) {
      status = 'excluded';
    } else if (!qualifies || !inTrackingScope) {
      status = 'evidence-only';
    } else if (dateConflict) {
      status = 'pending_review';
    } else {
      status = 'counted';
    }

    const itemDeviceConflicts = deviceConflictsByVideo.get(videoId) ?? [];

    items.push({
      videoId,
      title: meta.title,
      channelId: meta.channelId,
      channelTitle: meta.channelTitle,
      availability: meta.availability,
      language,
      languageSource,
      languageUncertain,
      estimatedDurationSeconds,
      creditedDurationSeconds,
      durationLabel,
      metadataSource: meta.metadataSource,
      status,
      qualifies,
      evidence: evidenceInImportOrder,
      attributedDay,
      dateLabel,
      dateUncertain,
      excluded,
      dateConflict,
      hasUnreviewedNewEvidence,
      unreviewedNewEvidenceIds,
      deviceConflicts: itemDeviceConflicts,
    });
  }

  return items.sort((a, b) => a.videoId.localeCompare(b.videoId));
}

export function computeTotals(state: TrackerState, referenceDay?: string): TotalsReport {
  return computeLibraryTotals(state, projectLibrary(state), referenceDay);
}

function computeLibraryTotals(state: TrackerState, items: LibraryItem[], referenceDay?: string): TotalsReport {
  const byLanguage: Record<string, LanguageTotals> = Object.create(null);
  const today = referenceDay ?? formatDayInTimeZone(new Date().toISOString(), state.settings.timeZone);
  const thisMonth = formatMonthFromDay(today);

  const ensureLang = (lang: string): LanguageTotals => {
    if (!byLanguage[lang]) {
      byLanguage[lang] = {
        language: lang,
        dailyMinutes: {},
        monthlyMinutes: {},
        undatedMinutes: 0,
        lifetimeMinutes: 0,
        countedVideos: 0,
        evidenceOnlyVideos: 0,
        pendingReviewVideos: 0,
        excludedVideos: 0,
        unknownDurationCountedVideos: 0,
        goals: [],
        milestones: [],
      };
    }
    return byLanguage[lang]!;
  };

  for (const item of items) {
    const langKey = item.language ?? 'unassigned';
    const bucket = ensureLang(langKey);

    if (item.status === 'excluded') {
      bucket.excludedVideos += 1;
      continue;
    }
    if (item.status === 'evidence-only') {
      bucket.evidenceOnlyVideos += 1;
      continue;
    }
    if (item.status === 'pending_review') {
      bucket.pendingReviewVideos += 1;
      continue;
    }

    // status === 'counted'
    bucket.countedVideos += 1;
    if (item.creditedDurationSeconds === null) {
      bucket.unknownDurationCountedVideos += 1;
      continue;
    }

    const minutes = item.creditedDurationSeconds / 60;
    bucket.lifetimeMinutes += minutes;

    if (item.attributedDay) {
      const month = formatMonthFromDay(item.attributedDay);
      bucket.dailyMinutes[item.attributedDay] =
        (bucket.dailyMinutes[item.attributedDay] ?? 0) + minutes;
      bucket.monthlyMinutes[month] = (bucket.monthlyMinutes[month] ?? 0) + minutes;
    } else {
      bucket.undatedMinutes += minutes;
    }
  }

  // Attach goals and milestones
  for (const goal of state.goals) {
    const bucket = ensureLang(goal.language);
    const currentMinutes =
      goal.period === 'daily'
        ? (bucket.dailyMinutes[today] ?? 0)
        : goal.period === 'monthly'
          ? (bucket.monthlyMinutes[thisMonth] ?? 0)
          : bucket.lifetimeMinutes;
    bucket.goals.push({
      goal,
      currentMinutes,
      percent: goal.targetMinutes > 0 ? Math.min(100, (currentMinutes / goal.targetMinutes) * 100) : 0,
    });
  }

  for (const milestone of state.milestones) {
    const bucket = ensureLang(milestone.language);
    const currentHours = bucket.lifetimeMinutes / 60;
    bucket.milestones.push({
      milestone,
      currentHours,
      reached: currentHours >= milestone.targetHours,
    });
  }

  return {
    timeZone: state.settings.timeZone,
    byLanguage,
  };
}

export function searchLibrary(state: TrackerState, filter: LibraryFilter): LibraryItem[] {
  const items = projectLibrary(state);
  const needle = filter.search?.trim().toLowerCase();
  return items.filter((item) => {
    if (filter.language && item.language !== filter.language) return false;
    if (filter.status && item.status !== filter.status) return false;
    if (filter.onlyUncertainLanguage && !item.languageUncertain) return false;
    if (filter.onlyPendingReview && item.status !== 'pending_review') return false;
    if (filter.onlyUndated && item.attributedDay !== null) return false;
    if (needle) {
      const hay = `${item.videoId} ${item.title} ${item.channelTitle ?? ''} ${item.language ?? ''}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

// --- Previews & Undoable Mutations ---

export interface RuleChangePreview {
  newlyCounted: number;
  noLongerCounted: number;
  affectedVideoIds: string[];
}

export function previewQualificationChange(
  state: TrackerState,
  nextRule: QualificationRule,
): RuleChangePreview {
  const before = new Map(projectLibrary(state).map((i) => [i.videoId, i.status]));
  const simulated: TrackerState = {
    ...state,
    settings: { ...state.settings, qualificationRule: nextRule },
  };
  const after = projectLibrary(simulated);

  let newlyCounted = 0;
  let noLongerCounted = 0;
  const affectedVideoIds: string[] = [];

  for (const item of after) {
    const prev = before.get(item.videoId);
    if (prev !== item.status) {
      affectedVideoIds.push(item.videoId);
      if (item.status === 'counted' && prev !== 'counted') newlyCounted += 1;
      if (prev === 'counted' && item.status !== 'counted') noLongerCounted += 1;
    }
  }

  return { newlyCounted, noLongerCounted, affectedVideoIds };
}

export function applyQualificationChange(
  state: TrackerState,
  nextRule: QualificationRule,
): TrackerState {
  const next = pushUndo(state, 'Update qualification rule', {
    kind: 'qualification_rule',
    previousRule: state.settings.qualificationRule,
  });
  return {
    ...next,
    settings: { ...next.settings, qualificationRule: structuredClone(nextRule) },
  };
}

export interface ChannelLanguageImpact {
  affectedVideoCount: number;
  preservedOverrideCount: number;
  totalsBefore: TotalsReport;
  totalsAfter: TotalsReport;
}

export interface ChannelLanguageChangePreview extends ChannelLanguageImpact {
  channelId: string;
  previousLanguage: string | null;
  newLanguage: string;
  applyToExisting: boolean;
}

export function previewChannelLanguageChange(
  state: TrackerState,
  channelId: string,
  newLanguage: string,
  applyToExisting: boolean,
): ChannelLanguageChangePreview {
  const simulated = setChannelLanguage(state, channelWithLanguage(channelId, newLanguage), applyToExisting);
  return {
    channelId,
    previousLanguage: state.channels[channelId]?.language ?? null,
    newLanguage,
    applyToExisting,
    ...previewChannelLanguageImpact(state, simulated, new Set([channelId])),
  };
}

export function previewChannelLanguageImpact(
  state: TrackerState,
  simulated: TrackerState,
  channelIds: ReadonlySet<string>,
): ChannelLanguageImpact {
  const itemsBefore = projectLibrary(state);
  const itemsAfter = projectLibrary(simulated);
  const previousByVideo = new Map(itemsBefore.map((item) => [item.videoId, item]));
  let affectedVideoCount = 0;
  let preservedOverrideCount = 0;
  for (const item of itemsAfter) {
    if (!item.channelId || !channelIds.has(item.channelId)) continue;
    if (state.videoOverrides[item.videoId]?.languageOverridden) {
      preservedOverrideCount += 1;
    }
    const previous = previousByVideo.get(item.videoId);
    if (previous?.language !== item.language || previous.status !== item.status) affectedVideoCount += 1;
  }

  return {
    affectedVideoCount,
    preservedOverrideCount,
    totalsBefore: computeLibraryTotals(state, itemsBefore),
    totalsAfter: computeLibraryTotals(simulated, itemsAfter),
  };
}

function channelWithLanguage(
  channelId: string,
  language: string,
  channelTitle?: string,
): ChannelConfig {
  return {
    channelId,
    channelTitle,
    language,
    updatedAt: new Date().toISOString(),
  };
}

export function mergeChannelSubscription(
  subscription: ChannelSubscription,
  existing?: ChannelConfig,
): ChannelConfig {
  return {
    ...subscription,
    channelTitle: subscription.channelTitle ?? existing?.channelTitle,
    language: existing?.language ?? '',
  };
}

export function setChannelLanguage(
  state: TrackerState,
  channel: ChannelConfig,
  applyToExisting: boolean,
): TrackerState {
  return updateChannelLanguages(state, [channel], applyToExisting, false);
}

export function applyChannelLanguageChanges(
  state: TrackerState,
  channels: ChannelConfig[],
  applyToExisting: boolean,
): TrackerState {
  return updateChannelLanguages(state, channels, applyToExisting, true);
}

function updateChannelLanguages(
  state: TrackerState,
  channels: ChannelConfig[],
  applyToExisting: boolean,
  recordUndo: boolean,
): TrackerState {
  if (channels.length === 0) return state;
  const nextOverrides = { ...state.videoOverrides };
  const changes = new Map<string, ChannelLanguageUndo>();
  const updates = channels.map((channel) => {
    const { channelId, channelTitle } = channel;
    const previousChannel = Object.hasOwn(state.channels, channelId) ? state.channels[channelId] : undefined;
    changes.set(channelId, { channelId, previousChannel, appliedChannelTitle: channelTitle, previousOverrides: {} });
    return [channelId, { ...channel, channelTitle: channelTitle ?? previousChannel?.channelTitle }] as const;
  });

  if (!applyToExisting || Object.values(state.videoOverrides).some((override) => override.assignedChannelLanguage !== undefined)) {
    for (const { videoId, channelId } of projectLibrary(state)) {
      const change = channelId ? changes.get(channelId) : undefined;
      if (!change) continue;
      const existing = state.videoOverrides[videoId];
      if ((existing?.assignedChannelLanguage !== undefined) !== applyToExisting) continue;
      if (recordUndo) change.previousOverrides[videoId] = existing ?? null;
      if (applyToExisting) {
        const updated = { ...existing! };
        delete updated.assignedChannelLanguage;
        nextOverrides[videoId] = updated;
      } else {
        nextOverrides[videoId] = {
          videoId,
          languageOverridden: false,
          excluded: false,
          ...existing,
          // An empty snapshot preserves the prior unassigned tracking scope.
          assignedChannelLanguage: change.previousChannel?.language ?? '',
        };
      }
    }
  }

  const nextState = {
    ...state,
    channels: { ...state.channels, ...Object.fromEntries(updates) },
    videoOverrides: nextOverrides,
  };
  if (!recordUndo) return nextState;
  if (changes.size === 1) {
    const channel = channels[0]!;
    return pushUndo(nextState, `Change channel ${channel.channelId} language to ${channel.language}`, {
      kind: 'channel_language',
      ...changes.get(channel.channelId)!,
    });
  }
  return pushUndo(nextState, `Change languages for ${changes.size} channels`, {
    kind: 'bulk_channel_languages',
    changes: [...changes.values()],
  });
}

export function restoreChannelLanguage(
  state: TrackerState,
  channelId: string,
  channel: ChannelConfig | null,
  assignments: Record<string, string | null>,
  appliedChannelTitle?: string,
): TrackerState {
  const channels = { ...state.channels };
  if (channel) {
    const currentTitle = state.channels[channelId]?.channelTitle;
    const channelTitle = currentTitle === appliedChannelTitle ? channel.channelTitle : currentTitle;
    channels[channelId] = { ...channel, channelTitle };
  } else {
    delete channels[channelId];
  }

  const videoOverrides = { ...state.videoOverrides };
  for (const [videoId, language] of Object.entries(assignments)) {
    const current = videoOverrides[videoId];
    if (language !== null) {
      videoOverrides[videoId] = {
        videoId,
        languageOverridden: false,
        excluded: false,
        ...current,
        assignedChannelLanguage: language,
      };
    } else if (current?.assignedChannelLanguage !== undefined) {
      const updated = { ...current };
      delete updated.assignedChannelLanguage;
      videoOverrides[videoId] = updated;
    }
  }
  return { ...state, channels, videoOverrides };
}

export function applyChannelLanguageChange(
  state: TrackerState,
  channelId: string,
  newLanguage: string,
  applyToExisting: boolean,
  channelTitle?: string,
): TrackerState {
  return applyChannelLanguageChanges(
    state,
    [channelWithLanguage(channelId, newLanguage, channelTitle || undefined)],
    applyToExisting,
  );
}

export interface TimeZoneChangePreview {
  previousTimeZone: string;
  nextTimeZone: string;
  changedDayVideoIds: string[];
  totalsBefore: TotalsReport;
  totalsAfter: TotalsReport;
}

export function previewTimeZoneChange(
  state: TrackerState,
  nextTimeZone: string,
): TimeZoneChangePreview {
  if (!validateTimeZone(nextTimeZone)) {
    throw new Error(`Invalid IANA time zone: ${nextTimeZone}`);
  }
  const beforeItems = new Map(projectLibrary(state).map((i) => [i.videoId, i.attributedDay]));
  const simulated: TrackerState = {
    ...state,
    settings: { ...state.settings, timeZone: nextTimeZone },
  };
  const afterItems = projectLibrary(simulated);
  const changedDayVideoIds = afterItems
    .filter((i) => beforeItems.get(i.videoId) !== i.attributedDay)
    .map((i) => i.videoId);

  return {
    previousTimeZone: state.settings.timeZone,
    nextTimeZone,
    changedDayVideoIds,
    totalsBefore: computeTotals(state),
    totalsAfter: computeTotals(simulated),
  };
}

export function applyTimeZoneChange(state: TrackerState, nextTimeZone: string): TrackerState {
  if (!validateTimeZone(nextTimeZone)) {
    throw new Error(`Invalid IANA time zone: ${nextTimeZone}`);
  }
  const withUndo = pushUndo(state, `Change time zone to ${nextTimeZone}`, {
    kind: 'time_zone',
    previousTimeZone: state.settings.timeZone,
  });
  return {
    ...withUndo,
    settings: { ...withUndo.settings, timeZone: nextTimeZone },
  };
}

export function setVideoLanguageOverride(
  state: TrackerState,
  videoId: string,
  language: string,
): TrackerState {
  const withUndo = pushUndo(state, `Set language for ${videoId}`, {
    kind: 'video_override',
    videoId,
    field: 'language',
    previousOverride: state.videoOverrides[videoId],
  });
  const prev = withUndo.videoOverrides[videoId];
  return {
    ...withUndo,
    videoOverrides: {
      ...withUndo.videoOverrides,
      [videoId]: {
        videoId,
        excluded: prev?.excluded ?? false,
        ...prev,
        language,
        languageOverridden: true,
      },
    },
  };
}

export function setVideoCreditedDuration(
  state: TrackerState,
  videoId: string,
  durationSeconds: number,
): TrackerState {
  if (durationSeconds < 0 || !Number.isFinite(durationSeconds)) {
    throw new Error(`Invalid durationSeconds: ${durationSeconds}`);
  }
  const withUndo = pushUndo(state, `Adjust duration for ${videoId}`, {
    kind: 'video_override',
    videoId,
    field: 'duration',
    previousOverride: state.videoOverrides[videoId],
  });
  const prev = withUndo.videoOverrides[videoId];
  return {
    ...withUndo,
    videoOverrides: {
      ...withUndo.videoOverrides,
      [videoId]: {
        videoId,
        languageOverridden: prev?.languageOverridden ?? false,
        excluded: prev?.excluded ?? false,
        ...prev,
        creditedDurationSeconds: durationSeconds,
      },
    },
  };
}

export function setVideoExcluded(
  state: TrackerState,
  videoId: string,
  excluded: boolean,
): TrackerState {
  const withUndo = pushUndo(state, excluded ? `Exclude ${videoId}` : `Restore ${videoId}`, {
    kind: 'video_override',
    videoId,
    field: 'excluded',
    previousOverride: state.videoOverrides[videoId],
  });
  const prev = withUndo.videoOverrides[videoId];
  return {
    ...withUndo,
    videoOverrides: {
      ...withUndo.videoOverrides,
      [videoId]: {
        videoId,
        languageOverridden: prev?.languageOverridden ?? false,
        ...prev,
        excluded,
        excludedAt: excluded ? new Date().toISOString() : undefined,
      },
    },
  };
}

export function assignVideoDate(
  state: TrackerState,
  videoId: string,
  day: string | null,
  mode: 'manual' | 'automatic' = 'manual',
): TrackerState {
  if (day !== null && !isCalendarDay(day)) {
    throw new Error(`Enter a valid calendar date in YYYY-MM-DD format: ${day}`);
  }
  const withUndo = pushUndo(state, `Resolve date for ${videoId}`, {
    kind: 'video_override',
    videoId,
    field: 'dateResolution',
    previousOverride: state.videoOverrides[videoId],
  });
  const item = projectLibrary(withUndo).find((i) => i.videoId === videoId);
  const evidenceIdsAtResolution = item
    ? buildCompetingCandidates(
        item.evidence,
        evaluateQualificationRule(item.evidence, withUndo.settings.qualificationRule).matchedPositiveEventTypes,
        withUndo.settings.timeZone,
      ).map((c) => c.evidenceId)
    : [];

  const prev = withUndo.videoOverrides[videoId];
  return {
    ...withUndo,
    videoOverrides: {
      ...withUndo.videoOverrides,
      [videoId]: {
        videoId,
        languageOverridden: prev?.languageOverridden ?? false,
        excluded: prev?.excluded ?? false,
        ...prev,
        manualDay: day,
        dateResolution: {
          resolvedDay: day,
          mode,
          resolvedAt: new Date().toISOString(),
          evidenceIdsAtResolution,
        },
      },
    },
  };
}

export interface BulkResolutionPreview {
  affectedCount: number;
  resolvedVideoIds: string[];
  exceptions: Array<{ videoId: string; reason: string }>;
}

export function previewBulkConflictResolution(
  state: TrackerState,
  videoIds: string[],
  strategy: Exclude<ConflictResolutionPolicy, 'review_queue'>,
): BulkResolutionPreview {
  const items = new Map(projectLibrary(state).map((i) => [i.videoId, i]));
  const resolvedVideoIds: string[] = [];
  const exceptions: Array<{ videoId: string; reason: string }> = [];

  for (const videoId of videoIds) {
    const item = items.get(videoId);
    if (!item || !item.dateConflict) {
      exceptions.push({ videoId, reason: 'No active date conflict' });
      continue;
    }
    const winner = pickAutomaticCandidate(item.dateConflict.candidates, strategy);
    if (!winner) {
      exceptions.push({ videoId, reason: 'Candidates could not be compared reliably' });
      continue;
    }
    resolvedVideoIds.push(videoId);
  }

  return {
    affectedCount: resolvedVideoIds.length,
    resolvedVideoIds,
    exceptions,
  };
}

export function applyBulkConflictResolution(
  state: TrackerState,
  videoIds: string[],
  strategy: Exclude<ConflictResolutionPolicy, 'review_queue'>,
  mode: 'manual' | 'automatic' = 'manual',
): { state: TrackerState; preview: BulkResolutionPreview } {
  const preview = previewBulkConflictResolution(state, videoIds, strategy);
  if (preview.resolvedVideoIds.length === 0) return { state, preview };
  const prevOverrides: Record<string, VideoUserOverrides | null> = {};
  for (const videoId of preview.resolvedVideoIds) {
    prevOverrides[videoId] = state.videoOverrides[videoId] ?? null;
  }
  let next = pushUndo(state, `Bulk resolve ${preview.affectedCount} date conflicts`, {
    kind: 'bulk_video_overrides',
    previousOverrides: prevOverrides,
  });
  const items = new Map(projectLibrary(next).map((i) => [i.videoId, i]));

  for (const videoId of preview.resolvedVideoIds) {
    const item = items.get(videoId)!;
    const winner = pickAutomaticCandidate(item.dateConflict!.candidates, strategy)!;
    const prev = next.videoOverrides[videoId];
    next = {
      ...next,
      videoOverrides: {
        ...next.videoOverrides,
        [videoId]: {
          videoId,
          languageOverridden: prev?.languageOverridden ?? false,
          excluded: prev?.excluded ?? false,
          ...prev,
          manualDay: winner.day,
          dateResolution: {
            resolvedDay: winner.day,
            mode,
            policyUsed: strategy,
            resolvedAt: new Date().toISOString(),
            evidenceIdsAtResolution: item.dateConflict!.candidates.map((c) => c.evidenceId),
          },
        },
      },
    };
  }

  return { state: next, preview };
}

export function addGoal(state: TrackerState, goal: Goal): TrackerState {
  return {
    ...state,
    goals: [...state.goals.filter((g) => g.id !== goal.id), goal],
  };
}

export function addMilestone(state: TrackerState, milestone: Milestone): TrackerState {
  return {
    ...state,
    milestones: [...state.milestones.filter((m) => m.id !== milestone.id), milestone],
  };
}
