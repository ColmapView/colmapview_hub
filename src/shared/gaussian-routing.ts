import { isHexHash, isSafeCount, isSafeRelativePath, manifestAssetUrl, manifestViewerUrlMatches, sameFileMap } from './evidence-validation';

export interface GaussianAsset {
  path: string; url: string; format: 'ply' | 'splat' | 'sog'; bytes: number; gaussians: number;
  role: 'model' | 'change_subset'; headerSha256: string; headerBytes: number;
  allowOrigin: string; headerCheckedAt: string; association: string;
}
export interface GaussianRoutingEvidence {
  sourceId: string; revision: string; kind: string; path: string; files: Record<string, string> | null;
  baseViewerUrl: string; url: string; sha256: string; receiptSha256: string;
  checkedAt: string; viewerVersion: string; viewerCommit: string; assets: GaussianAsset[];
}
function validBase(value: string): boolean {
  try {
    const target = new URL(value).searchParams.get('url');
    if (!target) return false;
    const dataset = new URL(target);
    return ['https:', 'http:'].includes(dataset.protocol) && !dataset.username && !dataset.password && !dataset.hash
      && manifestViewerUrlMatches(value, { url: target });
  }
  catch { return false; }
}

export function isGaussianRoutingEvidence(value: unknown, sourceId: string, revision: string | undefined,
  kind: string, path: string, files: Record<string, string> | null, viewerUrl: string | undefined): value is GaussianRoutingEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as GaussianRoutingEvidence;
  return sourceId.startsWith('hf:') && item.sourceId === sourceId && item.revision === revision && isHexHash(revision, 40)
    && item.kind === kind && item.path === path && sameFileMap(item.files, files)
    && isHexHash(item.sha256) && isHexHash(item.receiptSha256) && isHexHash(item.viewerCommit, 40) && item.viewerVersion === '0.25.0'
    && typeof item.checkedAt === 'string' && Boolean(item.checkedAt) && typeof item.baseViewerUrl === 'string'
    && validBase(item.baseViewerUrl)
    && item.url === manifestAssetUrl(item.sha256)
    && manifestViewerUrlMatches(viewerUrl, item)
    && Array.isArray(item.assets) && item.assets.length > 0 && item.assets.length <= 1024
    && item.assets.every(asset => asset && isSafeRelativePath(asset.path, { allowQueryOrHash: true })
      && ['ply', 'splat', 'sog'].includes(asset.format) && asset.path.endsWith(`.${asset.format}`)
      && asset.url === `https://huggingface.co/datasets/${sourceId.slice(3)}/resolve/${revision}/${asset.path.split('/').map(encodeURIComponent).join('/')}`
      && isSafeCount(asset.bytes, 1) && isSafeCount(asset.gaussians, 1) && isSafeCount(asset.headerBytes, 1) && asset.headerBytes <= asset.bytes
      && isHexHash(asset.headerSha256) && ['model', 'change_subset'].includes(asset.role)
      && ['*', 'https://colmapview.opsiclear.com'].includes(asset.allowOrigin) && Boolean(asset.headerCheckedAt) && Boolean(asset.association))
    && new Set(item.assets.map(asset => asset.url)).size === item.assets.length;
}
