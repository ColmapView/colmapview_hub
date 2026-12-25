import { isHexHash, isSafeCount, MANIFEST_BASE_URL, manifestAssetUrl, manifestViewerUrlMatches, sameFileMap } from './evidence-validation';

/** Offline operator review only; no credentials or runtime source ingestion. */
export interface SourcePairRepairEvidence {
  sourceId: string; revision: string; kind: string; path: string; files: Record<string, string>;
  originalViewerUrl: string; url: string; sha256: string; receiptSha256: string;
  checkedAt: string; photos: number; samples: number; archiveUrl: string;
}
function originalTarget(value: unknown): string | null {
  try { return typeof value === 'string' ? new URL(value).searchParams.get('url') : null; }
  catch { return null; }
}
const ORIGINAL_MANIFEST_REGEX = new RegExp(`^${MANIFEST_BASE_URL.replaceAll('.', '\\.')}[a-f0-9]{64}\\.manifest\\.json$`);
export function isSourcePairRepair(value: unknown, sourceId: string, revision: string | undefined,
  kind: string, path: string, files: Record<string, string> | null, viewerUrl: string | undefined,
  poses: number | null | undefined): value is SourcePairRepairEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !files) return false;
  const item = value as SourcePairRepairEvidence;
  const original = originalTarget(item.originalViewerUrl);
  return item.sourceId === sourceId && item.revision === revision && isHexHash(revision, 40)
    && item.kind === kind && kind === 'colmap' && item.path === path
    && sameFileMap(item.files, files)
    && isHexHash(item.sha256) && isHexHash(item.receiptSha256) && Boolean(item.checkedAt)
    && item.url === manifestAssetUrl(item.sha256)
    && Boolean(original && ORIGINAL_MANIFEST_REGEX.test(original))
    && manifestViewerUrlMatches(item.originalViewerUrl, { url: original! }) && manifestViewerUrlMatches(viewerUrl, item)
    && isSafeCount(item.photos, 1) && item.photos === poses
    && isSafeCount(item.samples, 4) && item.samples <= item.photos
    && typeof item.archiveUrl === 'string' && /^https:\/\/huggingface\.co\/datasets\/[^/?#]+\/[^/?#]+\/resolve\/[a-f0-9]{40}\/[^?#]+\.zip$/.test(item.archiveUrl);
}
