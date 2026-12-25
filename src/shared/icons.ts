export interface IconShape {
  readonly tag: 'rect' | 'path' | 'circle' | 'polygon';
  readonly attributes: Readonly<Record<string, string>>;
}

export const ICON_SVG_ATTRS = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '1.75',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': 'true',
  focusable: 'false',
} as const;

export const ICON_SHAPES = {
  datasets: [
    { tag: 'rect', attributes: { x: '3', y: '3', width: '7', height: '7', rx: '1' } },
    { tag: 'rect', attributes: { x: '14', y: '3', width: '7', height: '7', rx: '1' } },
    { tag: 'rect', attributes: { x: '3', y: '14', width: '7', height: '7', rx: '1' } },
    { tag: 'rect', attributes: { x: '14', y: '14', width: '7', height: '7', rx: '1' } },
  ],
  viewer: [{ tag: 'path', attributes: { d: 'm12 3 9 5v8l-9 5-9-5V8l9-5Zm0 10 9-5M12 13 3 8m9 5v8' } }],
  dark: [{ tag: 'path', attributes: { d: 'M20.9 13a9 9 0 0 1-9.9-9.9A9 9 0 1 0 20.9 13Z' } }],
  light: [
    { tag: 'circle', attributes: { cx: '12', cy: '12', r: '4' } },
    { tag: 'path', attributes: { d: 'M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' } },
  ],
  system: [
    { tag: 'rect', attributes: { x: '3', y: '4', width: '18', height: '12', rx: '2' } },
    { tag: 'path', attributes: { d: 'M8 20h8m-4-4v4' } },
  ],
  reset: [{ tag: 'path', attributes: { d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5' } }],
  search: [
    { tag: 'circle', attributes: { cx: '10.5', cy: '10.5', r: '6.5' } },
    { tag: 'path', attributes: { d: 'm16 16 4.5 4.5' } },
  ],
  shuffle: [{ tag: 'path', attributes: { d: 'M3 6h3c5 0 7 12 12 12h3M3 18h3c2 0 3.5-2 5-4.5M13 10.5C14.5 8 16 6 18 6h3m-3-3 3 3-3 3m0 6 3 3-3 3' } }],
  close: [{ tag: 'path', attributes: { d: 'm6 6 12 12M6 18 18 6' } }],
  filters: [
    { tag: 'path', attributes: { d: 'M4 7h3m6 0h7M4 17h7m6 0h3' } },
    { tag: 'circle', attributes: { cx: '10', cy: '7', r: '3' } },
    { tag: 'circle', attributes: { cx: '14', cy: '17', r: '3' } },
  ],
  info: [
    { tag: 'circle', attributes: { cx: '12', cy: '12', r: '9' } },
    { tag: 'path', attributes: { d: 'M12 16v-4' } },
    { tag: 'circle', attributes: { cx: '12', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' } },
  ],
  external: [{ tag: 'path', attributes: { d: 'M15 3h6v6m0-6L10 14M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6' } }],
  copy: [
    { tag: 'rect', attributes: { x: '8', y: '8', width: '12', height: '13', rx: '2' } },
    { tag: 'path', attributes: { d: 'M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3' } },
  ],
  pause: [
    { tag: 'rect', attributes: { x: '6', y: '4', width: '4', height: '16', rx: '1' } },
    { tag: 'rect', attributes: { x: '14', y: '4', width: '4', height: '16', rx: '1' } },
  ],
  play: [{ tag: 'polygon', attributes: { points: '7 4 19 12 7 20 7 4' } }],
} as const satisfies Record<string, readonly IconShape[]>;

export type IconName = keyof typeof ICON_SHAPES;

const serializeAttrs = (attrs: Readonly<Record<string, string>>) =>
  Object.entries(attrs).map(([key, value]) => `${key}="${value}"`).join(' ');

const svgHeader = `<svg ${serializeAttrs(ICON_SVG_ATTRS)}>`;

/** ColmapView's 24px rounded icon family; owning controls supply accessible names. */
export function icon(name: IconName): string {
  const body = ICON_SHAPES[name].map(({ tag, attributes }) => `<${tag} ${serializeAttrs(attributes)}/>`).join('');
  return `${svgHeader}${body}</svg>`;
}
