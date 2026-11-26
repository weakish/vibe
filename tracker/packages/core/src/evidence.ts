import type { EvidenceRecord, VideoMetadataSnapshot } from './types.ts';

export function mergeEvidenceMetadata(
  evidence: EvidenceRecord,
  incoming?: VideoMetadataSnapshot,
): EvidenceRecord {
  if (!incoming) return evidence;
  const previous = evidence.metadata ?? {};
  const hasDuration = typeof previous.durationSeconds === 'number' &&
    Number.isFinite(previous.durationSeconds) && previous.durationSeconds > 0;
  const hasLanguage = Boolean(previous.audioLanguage);
  const metadata: VideoMetadataSnapshot = {
    title: previous.title && previous.title !== evidence.videoId ? previous.title : incoming.title ?? previous.title,
    channelId: previous.channelId ?? incoming.channelId,
    channelTitle: previous.channelTitle ?? incoming.channelTitle,
    durationSeconds: hasDuration ? previous.durationSeconds : incoming.durationSeconds ?? previous.durationSeconds,
    durationSource: hasDuration ? previous.durationSource : incoming.durationSource ?? previous.durationSource,
    audioLanguage: previous.audioLanguage ?? incoming.audioLanguage,
    languageUncertain: hasLanguage ? previous.languageUncertain : incoming.languageUncertain ?? previous.languageUncertain,
    availability: previous.availability && previous.availability !== 'available'
      ? previous.availability
      : incoming.availability ?? previous.availability,
    publishedAt: previous.publishedAt ?? incoming.publishedAt,
  };
  if (Object.entries(metadata).every(([key, value]) => value === previous[key as keyof VideoMetadataSnapshot])) {
    return evidence;
  }
  return { ...evidence, metadata };
}
