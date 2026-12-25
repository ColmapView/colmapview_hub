import { isHexHash, isSafeCount, isSafeRelativePath, manifestAssetUrl, manifestViewerUrlMatches, versionAtLeast } from './evidence-validation';

export interface SceneManifestEvidence {
  url: string;
  sha256: string;
  selectionSha256: string;
  counts: { cameras: number; images: number; points: number };
  pointSource: string | null;
  pointFormat: 'xyz_ply' | 'colmap_binary' | 'colmap_text' | 'numpy_frame' | 'archive_xyz_ply' | 'none';
  sourceCounts?: {cameras: number; images: number; points: number};
  frameIndices?: number[];
  pointAssociation?: {sceneRoot: string; method: 'identical_poses' | 'publisher_shared_world' | 'identical_native_model'};
  frameGeometry?: {sequencePath: string; frame: string; frameCount: number; role: 'points3D' | 'splat'; count: number;
    sourcePath: string; memberPath: string; memberSha256: string};
  photoCount: number;
  maskCount: number;
  maskRole: 'unknown' | 'foreground' | 'validity';
  exportSha256: string;
  viewerCommit: string;
  viewerVersion: string;
}

const pointSuffixes = { xyz_ply: '.ply', colmap_binary: '.bin', colmap_text: '.txt', numpy_frame: '.npz', archive_xyz_ply: '.tar.zst' } as const;
function validSourceSelection(item: Record<string, unknown>, selected: SceneManifestEvidence['counts'] | undefined): boolean {
  const source = item.sourceCounts as SceneManifestEvidence['sourceCounts'];
  if (source === undefined) return item.frameIndices === undefined && item.pointFormat !== 'numpy_frame';
  if (!['xyz_ply', 'numpy_frame'].includes(String(item.pointFormat))) return false;
  if (!source || !isSafeCount(source.cameras, 1) || !isSafeCount(source.images, 1) || source.points !== 0 || !selected) return false;
  if (item.frameIndices === undefined) return selected.cameras === source.cameras && selected.images === source.images;
  const indices = item.frameIndices;
  return Array.isArray(indices) && indices.length === selected.images && selected.images === selected.cameras
    && new Set(indices).size === indices.length && indices.every(index => isSafeCount(index) && index < source.images);
}
function validPointSource(format: unknown, path: unknown, points: unknown): boolean {
  if (format === 'none') return path === null && points === 0;
  return typeof format === 'string' && Object.hasOwn(pointSuffixes, format) && typeof path === 'string'
    && path.endsWith(pointSuffixes[format as keyof typeof pointSuffixes]);
}

function validPointAssociation(item: Record<string, unknown>): boolean {
  if (item.pointAssociation === undefined) return true;
  const association = item.pointAssociation as SceneManifestEvidence['pointAssociation'];
  const root = association?.sceneRoot;
  if (!association || !isSafeRelativePath(root)
    || typeof item.pointSource !== 'string' || !item.pointSource.startsWith(root + '/')
    || item.sourceCounts !== undefined || item.frameIndices !== undefined) return false;
  return association.method === 'identical_native_model'
    ? ['colmap_binary', 'colmap_text'].includes(String(item.pointFormat))
    : ['identical_poses', 'publisher_shared_world'].includes(association.method) && item.pointFormat === 'xyz_ply';
}

function validFrameGeometry(item: Record<string, unknown>, counts: SceneManifestEvidence['counts'] | undefined): boolean {
  if (item.frameGeometry === undefined) return item.pointFormat !== 'archive_xyz_ply';
  if (!versionAtLeast(item.viewerVersion, [0, 19, 10])) return false;
  const frame = item.frameGeometry as SceneManifestEvidence['frameGeometry'];
  if (!frame || !counts || !isSafeRelativePath(frame.sequencePath)
    || typeof frame.frame !== 'string' || !/^\d{7}$/.test(frame.frame) || !isSafeCount(frame.frameCount, 1) || !isSafeCount(frame.count, 1)
    || frame.memberPath !== frame.frame + '.ply' || !isHexHash(frame.memberSha256)
    || item.sourceCounts !== undefined || item.frameIndices !== undefined || item.pointAssociation !== undefined) return false;
  return frame.role === 'points3D'
    ? item.pointFormat === 'archive_xyz_ply' && frame.sourcePath === 'pointcloud/' + frame.sequencePath + '.tar.zst'
      && item.pointSource === frame.sourcePath && counts.points === frame.count
    : frame.role === 'splat' && frame.sourcePath === '3dgs/' + frame.sequencePath + '.zip'
      && item.pointFormat === 'none' && item.pointSource === null && counts.points === 0;
}

/** A manifest launch cannot inherit a native count or an unrelated viewer URL. */
export function isSceneManifestEvidence(value: unknown): value is SceneManifestEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const counts = item.counts as SceneManifestEvidence['counts'] | undefined;
  return isHexHash(item.sha256) && isHexHash(item.selectionSha256) && isHexHash(item.exportSha256) && isHexHash(item.viewerCommit, 40)
    && item.url === manifestAssetUrl(item.selectionSha256)
    && Boolean(counts) && isSafeCount(counts?.cameras, 1) && isSafeCount(counts?.images, 1) && isSafeCount(counts?.points)
    && isSafeCount(item.photoCount) && item.photoCount <= counts!.images
    && isSafeCount(item.maskCount) && item.maskCount <= item.photoCount
    && ['unknown', 'foreground', 'validity'].includes(String(item.maskRole))
    && validPointSource(item.pointFormat, item.pointSource, counts?.points)
    && validSourceSelection(item, counts)
    && validPointAssociation(item)
    && validFrameGeometry(item, counts)
    && typeof item.viewerVersion === 'string' && /^\d+\.\d+\.\d+$/.test(item.viewerVersion);
}

export { manifestViewerUrlMatches };
