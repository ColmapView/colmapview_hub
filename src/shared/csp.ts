import { LOOPBACK_HOSTS, VIEWER_ORIGINS } from './model';
import { HUB_ORIGIN } from './viewer-host';

const GA_TAG = 'https://www.googletagmanager.com';
const GA_COLLECT = 'https://*.google-analytics.com';

function serializeCsp(directives: readonly string[]): string {
  return directives.join('; ');
}

/** HTTP Content-Security-Policy header for Worker-served Hub pages. */
export function contentSecurityPolicy(local: boolean, analytics = false): string {
  const frames = [...VIEWER_ORIGINS, ...(local ? LOOPBACK_HOSTS.map(host => `http://${host}:*`) : [])];
  const tag = analytics ? ` ${GA_TAG}` : '';
  const collection = analytics ? ` ${GA_COLLECT}` : '';
  return serializeCsp([
    "default-src 'none'",
    `script-src 'self'${tag}`,
    "style-src 'self'",
    `img-src 'self'${tag}${collection}`,
    "font-src 'self'",
    `frame-src ${frames.join(' ')}`,
    `connect-src 'self'${tag}${collection}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ]);
}

/** Meta CSP for static GitHub Pages Hub documents (assets load from HUB_ORIGIN). */
export const GITHUB_FRONTEND_CSP = serializeCsp([
  "default-src 'none'",
  `script-src ${HUB_ORIGIN} ${GA_TAG}`,
  `style-src ${HUB_ORIGIN}`,
  `img-src ${HUB_ORIGIN} ${GA_TAG} ${GA_COLLECT} data:`,
  `font-src ${HUB_ORIGIN}`,
  `connect-src ${HUB_ORIGIN} ${GA_TAG} ${GA_COLLECT}`,
  "base-uri 'none'",
  "form-action 'self'",
]);

/** Meta CSP for static GitHub Pages redirect stubs. */
export const GITHUB_REDIRECT_CSP = serializeCsp([
  "default-src 'none'",
  `script-src ${HUB_ORIGIN}`,
  "base-uri 'none'",
]);
