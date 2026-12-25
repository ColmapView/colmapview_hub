import { isHexHash, isSafeCount, manifestAssetUrl, versionAtLeast } from './evidence-validation';
import { isVideoCaptureType, type VideoCaptureType } from './video-capture';

/** Model-bound media evidence. A decoded sample is separate from complete export verification. */
export interface VideoFrameMappingEvidence {
  schemaVersion: 1; manifestVersion: 4 | 5;
  url: string; sha256: string; baseManifestSha256: string; receiptSha256: string;
  revision: string; modelFiles: Record<string, string>;
  registeredImages: number; mappedImages: number; videoSources: number; sampleCount: number;
  temporalScope: 'per_pose' | 'synchronized';
  captureType?: VideoCaptureType;
  checkedAt: string; viewerCommit: string; viewerVersion: string;
}

export function isVideoFrameMappingEvidence(value: unknown, files: Record<string, string> | null,
  images: number | null | undefined, revision: string | undefined): value is VideoFrameMappingEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !files) return false;
  const item = value as VideoFrameMappingEvidence;
  return item.schemaVersion === 1 && [4, 5].includes(item.manifestVersion) && isHexHash(item.sha256) && isHexHash(item.baseManifestSha256)
    && isHexHash(item.receiptSha256) && isHexHash(item.viewerCommit, 40) && isHexHash(item.revision, 40) && item.revision === revision
    && item.url === manifestAssetUrl(item.sha256)
    && isSafeCount(item.registeredImages, 1) && item.registeredImages === images
    && isSafeCount(item.mappedImages, 1) && item.mappedImages <= item.registeredImages
    && isSafeCount(item.videoSources, 1) && item.videoSources <= item.mappedImages
    && isSafeCount(item.sampleCount, 1) && item.sampleCount >= item.videoSources
    && ['per_pose', 'synchronized'].includes(item.temporalScope)
    && (item.captureType === undefined || isVideoCaptureType(item.captureType))
    && versionAtLeast(item.viewerVersion, [0, 23, 0])
    && typeof item.checkedAt === 'string' && Number.isFinite(Date.parse(item.checkedAt))
    && Boolean(item.modelFiles) && typeof item.modelFiles === 'object' && !Array.isArray(item.modelFiles)
    && Object.keys(item.modelFiles).length >= 2 && ['cameras', 'images', 'points3d', 'rigs', 'frames'].filter(role => files[role] !== undefined).every(role => item.modelFiles[role] === files[role])
    && Object.entries(item.modelFiles).every(([role, path]) => ['cameras', 'images', 'points3d', 'rigs', 'frames'].includes(role) && path === files[role]);
}
