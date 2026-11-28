export type ImportMethod =
  | 'takeout_history'
  | 'takeout_likes'
  | 'takeout_playlist'
  | 'youtube_api_likes'
  | 'youtube_api_dislikes'
  | 'extension_history'
  | 'extension_likes'
  | 'public_playlist'
  | 'manual';

export type EvidenceEventType =
  | 'watch_history'
  | 'like'
  | 'dislike'
  | 'playlist_addition';

export type DateKind =
  | 'recorded_watch'
  | 'assumed_completion_like'
  | 'assumed_completion_dislike'
  | 'assumed_completion_playlist'
  | 'video_published'
  | 'unknown';

export type VideoAvailability =
  | 'available'
  | 'unavailable'
  | 'deleted'
  | 'private'
  | 'unresolvable';

export type DurationSource =
  | 'api'
  | 'piped'
  | 'invidious'
  | 'youtube_js'
  | 'page_data'
  | 'playlist'
  | 'user_adjusted'
  | 'unknown';

export type MetadataProviderKind =
  | 'none'
  | 'youtube_api'
  | 'piped'
  | 'invidious'
  | 'youtube_js';

export type ActiveMetadataProviderKind = Exclude<MetadataProviderKind, 'none'>;

export type YouTubeApiAuthMode = 'api_key' | 'proxy';

export type YouTubeJsMode = 'direct' | 'proxy';

export interface MetadataProviderConfig {
  provider: MetadataProviderKind;
  youtubeApi: {
    mode: YouTubeApiAuthMode;
    apiKey?: string;
    proxyUrl?: string;
  };
  piped: {
    instanceUrl: string;
  };
  invidious: {
    instanceUrl: string;
  };
  youtubeJs: {
    mode: YouTubeJsMode;
    proxyUrl?: string;
  };
}

export type CountingStatus =
  | 'counted'
  | 'evidence-only'
  | 'pending_review'
  | 'excluded';

export type ConflictResolutionPolicy =
  | 'review_queue'
  | 'first_imported'
  | 'last_imported'
  | 'earliest_eligible_date';

export type TrackingMode = 'channels' | 'languages' | 'both';

export type SyncMode =
  | 'local_only'
  | 'p2p_direct'
  | 'p2p_non_storing_relay'
  | 'e2ee_storing_relay'
  | 'self_hosted_unencrypted';

export type ImportOutcome = 'complete' | 'partial' | 'failed';

export type QualificationExpression =
  | { kind: 'atom'; eventType: EvidenceEventType }
  | { kind: 'not'; operand: QualificationExpression }
  | { kind: 'and'; operands: QualificationExpression[] }
  | { kind: 'or'; operands: QualificationExpression[] };

/**
 * Video qualification rule. When `expression` is set, it is parsed as a boolean
 * expression over evidence atoms (`watched`, `liked`, `disliked`, `playlist`)
 * with `AND`, `OR`, `NOT`, and parentheses. Otherwise falls back to legacy DNF
 * `clauses` where a video qualifies if any inner clause is satisfied.
 */
export interface QualificationRule {
  clauses: EvidenceEventType[][];
  expression?: string;
}

export interface VideoMetadataSnapshot {
  title?: string;
  channelId?: string;
  channelTitle?: string;
  durationSeconds?: number | null;
  durationSource?: DurationSource;
  audioLanguage?: string;
  languageUncertain?: boolean;
  availability?: VideoAvailability;
  publishedAt?: string;
  metadataSource?: ActiveMetadataProviderKind;
  fetchedAt?: string;
}

export interface EvidenceRecord {
  id: string;
  videoId: string;
  method: ImportMethod;
  eventType: EvidenceEventType;
  dateKind: DateKind;
  timestamp?: string;
  rawDateText?: string;
  hasTimeZone: boolean;
  originalOffset?: string;
  importedAt: string;
  importOrder: number;
  importBatchId: string;
  sourceRef?: string;
  metadata?: VideoMetadataSnapshot;
}

export interface DateResolution {
  resolvedDay: string | null; // YYYY-MM-DD or null for explicit undated
  mode: 'manual' | 'automatic';
  resolvedAt: string;
  policyUsed?: ConflictResolutionPolicy;
  evidenceIdsAtResolution: string[];
  note?: string;
}

export interface VideoUserOverrides {
  videoId: string;
  language?: string;
  languageOverridden: boolean;
  creditedDurationSeconds?: number | null;
  excluded: boolean;
  excludedAt?: string;
  manualDay?: string | null;
  dateResolution?: DateResolution;
  assignedChannelLanguage?: string;
}

export interface ChannelConfig {
  channelId: string;
  channelTitle?: string;
  language: string;
  updatedAt: string;
}

export type ChannelSubscription = Pick<ChannelConfig, 'channelId' | 'channelTitle' | 'updatedAt'>;

export interface Goal {
  id: string;
  language: string;
  targetMinutes: number;
  period: 'daily' | 'monthly' | 'lifetime';
}

export interface Milestone {
  id: string;
  language: string;
  targetHours: number;
  label: string;
}

export interface ImportProblem {
  code:
    | 'unavailable_video'
    | 'deleted_video'
    | 'missing_duration'
    | 'missing_language'
    | 'missing_date'
    | 'uncertain_timezone'
    | 'api_limit_capped'
    | 'api_pages_missing'
    | 'parse_error'
    | 'interrupted';
  videoId?: string;
  message: string;
}

export interface ImportBatchRecord {
  id: string;
  method: ImportMethod;
  scope: string;
  startedAt: string;
  completedAt?: string;
  outcome: ImportOutcome;
  isCapped: boolean;
  addedCount: number;
  matchedCount: number;
  problemCount: number;
  problems: ImportProblem[];
  errorMessage?: string;
}

export interface CompetingDateCandidate {
  evidenceId: string;
  method: ImportMethod;
  eventType: EvidenceEventType;
  dateKind: DateKind;
  day: string;
  timestamp: string;
  hasTimeZone: boolean;
  importOrder: number;
  isAssumed: boolean;
}

export interface DateConflictInfo {
  videoId: string;
  candidates: CompetingDateCandidate[];
  reason: 'spread_exceeds_one_day' | 'uncomparable_order_or_date' | 'auto_reopened';
  manualResolutionKept?: boolean;
  newEvidenceIds?: string[];
}

export interface DeviceEditConflict {
  id: string;
  entityType: 'video' | 'channel' | 'settings';
  entityId: string;
  field: string;
  values: Array<{
    opId: string;
    deviceId: string;
    hlc: string;
    value: unknown;
  }>;
  resolved: boolean;
}

export interface LibraryItem {
  videoId: string;
  title: string;
  channelId?: string;
  channelTitle?: string;
  availability: VideoAvailability;
  language: string | null;
  languageSource: 'video_override' | 'channel_default' | 'metadata' | 'unknown';
  languageUncertain: boolean;
  estimatedDurationSeconds: number | null;
  creditedDurationSeconds: number | null;
  durationLabel: 'estimated_full_duration' | 'user_adjusted' | 'unavailable';
  metadataSource?: ActiveMetadataProviderKind;
  status: CountingStatus;
  qualifies: boolean;
  evidence: EvidenceRecord[];
  attributedDay: string | null;
  dateLabel: 'recorded_watch' | 'assumed_completion' | 'user_resolved' | 'undated' | 'pending_review';
  dateUncertain: boolean;
  excluded: boolean;
  dateConflict?: DateConflictInfo;
  hasUnreviewedNewEvidence: boolean;
  unreviewedNewEvidenceIds: string[];
  deviceConflicts: DeviceEditConflict[];
}

export interface LanguageTotals {
  language: string;
  dailyMinutes: Record<string, number>;
  monthlyMinutes: Record<string, number>;
  undatedMinutes: number;
  lifetimeMinutes: number;
  countedVideos: number;
  evidenceOnlyVideos: number;
  pendingReviewVideos: number;
  excludedVideos: number;
  unknownDurationCountedVideos: number;
  goals: Array<{
    goal: Goal;
    currentMinutes: number;
    percent: number;
  }>;
  milestones: Array<{
    milestone: Milestone;
    reached: boolean;
    currentHours: number;
  }>;
}

export interface TotalsReport {
  timeZone: string;
  byLanguage: Record<string, LanguageTotals>;
}

export interface SyncStatus {
  mode: SyncMode;
  requiresBothOnline: boolean;
  pendingChanges: number;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
}

export interface TrackerSettings {
  trackingMode: TrackingMode;
  trackedLanguages: string[];
  timeZone: string; // IANA tz, default 'UTC'
  qualificationRule: QualificationRule;
  conflictPolicy: ConflictResolutionPolicy;
  conflictSpreadDays: number; // default 1
  metadataProvider?: MetadataProviderConfig;
}

export type VideoUndoField = 'language' | 'duration' | 'excluded' | 'dateResolution';

export interface ChannelLanguageUndo {
  channelId: string;
  previousChannel?: ChannelConfig;
  appliedChannelTitle?: string;
  previousOverrides: Record<string, VideoUserOverrides | null | undefined>;
}

export type UndoAction =
  | {
      kind: 'video_override';
      videoId: string;
      field: VideoUndoField;
      previousOverride?: VideoUserOverrides;
    }
  | {
      kind: 'bulk_video_overrides';
      previousOverrides: Record<string, VideoUserOverrides | null | undefined>;
    }
  | ({ kind: 'channel_language' } & ChannelLanguageUndo)
  | { kind: 'bulk_channel_languages'; changes: ChannelLanguageUndo[] }
  | {
      kind: 'qualification_rule';
      previousRule: QualificationRule;
    }
  | {
      kind: 'time_zone';
      previousTimeZone: string;
    };

export interface UndoEntry {
  id: string;
  label: string;
  timestamp: string;
  action: UndoAction;
}

export interface VaultNotification {
  id: string;
  kind: 'device_restore_inherit';
  deviceId: string;
  occurredAt: string;
  message: string;
}

export interface TrackerState {
  deviceId: string;
  nextImportOrder: number;
  settings: TrackerSettings;
  channels: Record<string, ChannelConfig>;
  evidenceById: Record<string, EvidenceRecord>;
  videoMetadata?: Record<string, VideoMetadataSnapshot>;
  videoOverrides: Record<string, VideoUserOverrides>;
  importBatches: ImportBatchRecord[];
  goals: Goal[];
  milestones: Milestone[];
  deviceConflicts: DeviceEditConflict[];
  notifications: VaultNotification[];
  syncStatus: SyncStatus;
  undoStack: UndoEntry[];
}

export interface LibraryFilter {
  search?: string;
  language?: string;
  status?: CountingStatus;
  onlyUncertainLanguage?: boolean;
  onlyPendingReview?: boolean;
  onlyUndated?: boolean;
}
