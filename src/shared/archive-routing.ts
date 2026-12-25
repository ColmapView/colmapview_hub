import { isHexHash, isSafeCount, manifestAssetUrl, versionAtLeast } from './evidence-validation';

export interface ArchiveRoutingEvidence {
  url: string;
  sha256: string;
  archivePath: string;
  bytes: number;
  indexBytes?: number;
  format: 'zip' | 'tar';
  photoLowerBound: number;
  sampleRegisteredName: string;
  sampleMemberPath: string;
  checkedAt: string;
  viewerVersion: string;
  viewerCommit: string;
}

export function isArchiveRoutingEvidence(value: unknown): value is ArchiveRoutingEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as ArchiveRoutingEvidence;
  return isHexHash(item.sha256)
    && item.url === manifestAssetUrl(item.sha256)
    && ['zip', 'tar'].includes(item.format) && typeof item.archivePath === 'string'
    && item.archivePath.endsWith('.' + item.format)
    && isSafeCount(item.bytes, 1)
    && isSafeCount(item.photoLowerBound, 1)
    && typeof item.sampleRegisteredName === 'string' && item.sampleRegisteredName.length > 0
    && typeof item.sampleMemberPath === 'string' && item.sampleMemberPath.length > 0
    && versionAtLeast(item.viewerVersion, [0, 19, 2])
    && (item.indexBytes === undefined || item.format === 'tar' && isSafeCount(item.indexBytes, 1)
      && item.indexBytes <= item.bytes && item.indexBytes % 512 === 0 && versionAtLeast(item.viewerVersion, [0, 20, 5]))
    && isHexHash(item.viewerCommit, 40)
    && typeof item.checkedAt === 'string' && Number.isFinite(Date.parse(item.checkedAt));
}
