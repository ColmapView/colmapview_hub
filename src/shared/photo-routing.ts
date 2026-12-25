import { isHexHash, isSafeCount, manifestAssetUrl, manifestViewerUrlMatches } from './evidence-validation';

/** Photo path evidence is independent of whole-model parsing and export checks. */
export interface PhotoRoutingEvidence {
  url: string;
  sha256: string;
  listedPhotos: number;
  mappedNames: number;
  nameCheck: { inspected: number; matched: number; registered: number | null; complete: boolean; ambiguous: number };
  checkedAt: string;
  viewerVersion: string;
  viewerCommit: string;
}

export function isPhotoRoutingEvidence(value: unknown): value is PhotoRoutingEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as PhotoRoutingEvidence, check = item.nameCheck;
  return isHexHash(item.sha256)
    && item.url === manifestAssetUrl(item.sha256)
    && isSafeCount(item.listedPhotos, 1) && isSafeCount(item.mappedNames, 1) && Boolean(check)
    && isSafeCount(check?.inspected, 1) && isSafeCount(check?.matched, 1) && check.matched <= check.inspected
    && item.mappedNames >= check.matched && isSafeCount(check.ambiguous) && check.ambiguous <= check.inspected - check.matched
    && (check.registered === null || isSafeCount(check.registered, check.inspected))
    && typeof check.complete === 'boolean' && check.complete === (check.registered === check.inspected)
    && isHexHash(item.viewerCommit, 40)
    && typeof item.viewerVersion === 'string' && /^\d+\.\d+\.\d+$/.test(item.viewerVersion)
    && typeof item.checkedAt === 'string' && Number.isFinite(Date.parse(item.checkedAt));
}

export const photoRoutingUrlMatches = manifestViewerUrlMatches;
