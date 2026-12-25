import { isHexHash, isSafeCount, manifestAssetUrl, versionAtLeast } from './evidence-validation';
import type { SceneManifestEvidence } from './scene-manifests';

/** An additive media receipt. The base manifest still owns native geometry/export evidence. */
export interface VideoFrameRoutingEvidence {
  captureType?: 'synchronized_multiview';
  url: string; sha256: string; baseManifestUrl: string; baseManifestSha256: string; receiptSha256: string;
  count: number; timestamp: number; frame: string; frameCount: number;
  checkedAt: string; viewerVersion: string; viewerCommit: string;
  sample: { name: string; sourcePath: string; sha256: string; width: number; height: number };
}

export function isVideoFrameRoutingEvidence(value: unknown, model: SceneManifestEvidence): value is VideoFrameRoutingEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as VideoFrameRoutingEvidence, frame = model.frameGeometry;
  const sample = item.sample;
  return Boolean(frame) && isHexHash(item.sha256) && isHexHash(item.receiptSha256) && isHexHash(item.viewerCommit, 40)
    && (item.captureType === undefined || item.captureType === 'synchronized_multiview')
    && item.url === manifestAssetUrl(item.sha256)
    && item.baseManifestUrl === model.url && item.baseManifestSha256 === model.sha256
    && item.count === model.counts.images && isSafeCount(item.timestamp) && item.timestamp < item.frameCount
    && item.frame === frame!.frame && item.frameCount === frame!.frameCount
    && versionAtLeast(item.viewerVersion, [0, 21, 0])
    && typeof item.checkedAt === 'string' && Number.isFinite(Date.parse(item.checkedAt))
    && Boolean(sample) && /^\d{4}\.png$/.test(sample?.name)
    && sample.sourcePath === `${frame!.sequencePath}/${frame!.sequencePath.split('/').at(-1)}_${sample.name.slice(0, -4)}.mp4`
    && isHexHash(sample.sha256) && isSafeCount(sample.width, 1) && isSafeCount(sample.height, 1) && sample.width * sample.height <= 16_000_000;
}
