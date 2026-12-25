export const MANIFEST_BASE_URL = 'https://colmapview.opsiclear.com/hub/datasets/individual/manifests/';
export const VIEWER_LAUNCH_ORIGIN = 'https://colmapview.opsiclear.com';

export function isHexHash(value: unknown, length = 64): value is string {
  return typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
}

export function isSafeCount(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

export function versionAtLeast(version: unknown, minimum: readonly [number, number, number]): boolean {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const parts = version.split('.').map(Number);
  return parts[0] > minimum[0] || parts[0] === minimum[0] && (parts[1] > minimum[1]
    || parts[1] === minimum[1] && parts[2] >= minimum[2]);
}

export function manifestAssetUrl(sha256: string): string {
  return `${MANIFEST_BASE_URL}${sha256}.manifest.json`;
}

export function manifestViewerUrlMatches(viewerUrl: string | undefined, target: { url: string }): boolean {
  try {
    const url = new URL(viewerUrl ?? '');
    return url.origin === VIEWER_LAUNCH_ORIGIN && url.pathname === '/' && !url.hash
      && [...url.searchParams].length === 1 && url.searchParams.get('url') === target.url;
  } catch { return false; }
}

export function sameFileMap(a: unknown, b: Record<string, string> | null): boolean {
  if (a === null) return b === null;
  return a !== null && typeof a === 'object' && !Array.isArray(a) && b !== null
    && Object.keys(a).length === Object.keys(b).length
    && Object.entries(a as Record<string, unknown>).every(([key, value]) => b[key] === value);
}

export function isSafeRelativePath(value: unknown, options: { allowQueryOrHash?: boolean } = {}): value is string {
  const forbidden = options.allowQueryOrHash ? /\\/ : /[\\?#]/;
  return typeof value === 'string' && value.length > 0 && !forbidden.test(value)
    && value.split('/').every(part => Boolean(part) && part !== '.' && part !== '..');
}
