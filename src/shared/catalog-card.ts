import { accessLabel, catalogOpenUrl, datasetFilterValue, datasetPath, deliveryLabel, isCatalogSourceUrl, providerLabel } from './catalog';
import type { CatalogSummary } from './catalog';
import { escapeHtml as escape } from './html';
import { licenseCategory, LICENSE_CATEGORY_LABELS } from './license-categories';
import { licenseTagLabel } from './license-tags';
import { photoLabel } from './scene-photos';
import { catalogCardTitle } from './catalog-title';
import { icon } from './icons';
import { datasetSharePath } from './dataset-share';
import { HUB_ORIGIN, hubViewerLink } from './viewer-host';
import type { ViewerHost, HubFrontend } from './viewer-host';
import { VIDEO_CAPTURE_LABELS } from './video-capture';
import { sceneContentsHtml, sceneDataText, sceneStatisticsHtml, sceneThumbnailHtml, sceneThumbnailCreditHtml, scenePlaceholderHtml } from './scene-contents';

export const DATASET_INFO_LABEL = 'Metadata';
export const DATASET_OPEN_CUE = 'Open 3D ↗';
export const datasetMetadataDialogId = (entryId: string): string => `metadata-${entryId}`;
export const datasetMetadataAriaLabel = (title: string): string => `Metadata for ${title}`;
export const datasetCardOpenAriaLabel = (action: string, title: string): string => `${action}: ${title}`;
export const datasetLicenseFactRows = (license: string, categoryLabel: string): [string, string][] => [
  ['License', license],
  ['License category', categoryLabel],
];

export function catalogCardHtml(entry: CatalogSummary, host?: ViewerHost, frontend?: HubFrontend, eager = false): string {
  const category = licenseCategory(entry);
  const canOpen = catalogOpenUrl(entry) !== datasetPath(entry);
  const action = canOpen ? entry.hasViewer ? 'Open in viewer' : 'Try in viewer · unchecked' : 'Source details';
  const metadataId = datasetMetadataDialogId(entry.id);
  const title = catalogCardTitle(entry);
  const preview = entry.access === 'gated' ? '' : sceneThumbnailHtml(entry, true, frontend === 'github' ? HUB_ORIGIN : '', eager);
  const share = datasetSharePath(entry.id, entry.shareName);
  const launchUrl = hubViewerLink(share || catalogOpenUrl(entry), host, frontend);
  const facts: [string, string][] = [
    ['Dataset', entry.dataset?.title || entry.title], ['Type', entry.itemKind || entry.formats.join(' · ') || 'Collection'],
    ['Source', providerLabel(entry.provider)], ...datasetLicenseFactRows(entry.license, LICENSE_CATEGORY_LABELS[category]),
    ['Access', accessLabel(entry.access)],
    ...(entry.photoStatus ? [['Images', photoLabel(entry.photoStatus)] as [string, string]] : []),
    ...(entry.videoCapture ? [['Video capture', VIDEO_CAPTURE_LABELS[entry.videoCapture]] as [string, string]] : []),
    ...(entry.availableData ? [['Available data', sceneDataText(entry.availableData)] as [string, string]] : []),
  ];
  const checks = [['Scene path', entry.title], ['Evidence', entry.statusLabel], ['Delivery', deliveryLabel(entry.delivery)]];
  const disambiguator = [
    entry.dataset?.label ? `<span>${escape(entry.dataset.label)}</span>` : '',
    share ? `<code class="mono-id">${escape(share)}</code>` : '',
  ].filter(Boolean).join('<span aria-hidden="true"> · </span>');
  return `<article class="card dataset-card" data-dataset-card data-entry-id="${escape(entry.id)}">`
    + '<div class="dataset-card-preview">' + (preview || scenePlaceholderHtml(entry))
    + (entry.access === 'gated' ? '<p class="dataset-review">Gated · HF login required</p>' : '')
    + (entry.statusLabel === 'Feature links need review' || entry.statusLabel === 'Calibration needs review'
      ? `<p class="dataset-review">${escape(entry.statusLabel)}</p>` : '')
    + `<button type="button" class="dataset-info icon-button" aria-label="${escape(datasetMetadataAriaLabel(entry.title))}" title="Dataset information" aria-haspopup="dialog" aria-controls="${metadataId}" aria-expanded="false">${icon('info')}<span class="dataset-info-label" aria-hidden="true">${DATASET_INFO_LABEL}</span></button>`
    + '</div>'
    + '<div class="dataset-card-body">'
    + `<h2><a class="dataset-open" href="${escape(launchUrl)}" title="${escape(title)}" aria-label="${escape(datasetCardOpenAriaLabel(action, title))}">${escape(title)}</a></h2>`
    + `<p class="dataset-card-subtitle">${disambiguator}<span class="dataset-open-cue" aria-hidden="true">${canOpen ? DATASET_OPEN_CUE : 'Details'}</span></p>`
    + '<div class="dataset-card-tags">' + sceneContentsHtml(entry.availableData)
    + (entry.videoCapture ? `<span class="dataset-tag" data-tag="video">${escape(VIDEO_CAPTURE_LABELS[entry.videoCapture])}</span>` : '')
    + `<span class="dataset-tag" data-license-category="${category}" aria-label="License: ${escape(entry.license)}">${escape(licenseTagLabel(entry.license, category))}</span></div>`
    + (!canOpen ? '<p class="dataset-link-note">Source only</p>' : !entry.hasViewer ? '<p class="dataset-link-note">Try · unchecked ↗</p>' : '')
    + '</div>'
    + `<dialog class="dataset-metadata" id="${metadataId}" aria-label="${escape(datasetMetadataAriaLabel(entry.title))}">`
    + `<div class="dataset-metadata-header"><h2>Dataset information</h2><button type="button" class="dataset-metadata-close icon-button" aria-label="Close" title="Close" autofocus>${icon('close')}</button></div>`
    + '<div class="dataset-metadata-content">'
    + `<h3 class="dataset-metadata-title">${escape(title).replaceAll('_', '_<wbr>')}</h3>` + sceneStatisticsHtml(entry.sceneStats)
    + `<dl>${facts.map(([label, value]) => `<div><dt>${label}</dt><dd${label === 'Images' && entry.photoStatus ? ` data-photo-status="${escape(entry.photoStatus)}"` : ''}>${escape(value)}</dd></div>`).join('')}</dl>`
    + `<p class="note">${escape(entry.description)}</p>`
    + (preview ? `<p class="dataset-photo-credit note">${entry.thumbnail!.videoFrame ? 'Video frame' : 'Photo'}: ${sceneThumbnailCreditHtml(entry.thumbnail!)}${entry.thumbnail!.crop === 'center_square' ? ' · Cropped' : ''}</p>` : '')
    + '<details class="dataset-metadata-checks"><summary>Verification details</summary>'
    + `<dl>${checks.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl></details></div>`
    + '<div class="dataset-metadata-links dataset-metadata-actions"><div class="dataset-metadata-primary">'
    + (canOpen ? `<a class="button dataset-metadata-open" href="${escape(launchUrl)}">${entry.hasViewer ? 'Open in viewer' : 'Try in viewer · unchecked'}</a>` : '')
    + (share ? `<button type="button" class="icon-button" data-copy-dataset-link="${share}" aria-label="Copy link" title="Copy link">${icon('copy')}</button><span class="note" data-copy-status role="status"></span>` : '')
    + '</div><div class="dataset-metadata-secondary">'
    + `<a href="${escape(hubViewerLink(datasetPath(entry), host, frontend))}">Full metadata</a>`
    + (entry.dataset ? `<a href="${escape(hubViewerLink('/hub/?dataset=' + encodeURIComponent(datasetFilterValue(entry)), host))}">Related scenes</a>` : '')
    + (isCatalogSourceUrl(entry.sourceUrl) ? `<a href="${escape(entry.sourceUrl)}" target="_blank" rel="noopener noreferrer">Original source${icon('external')}</a>` : '')
    + `${entry.testOrFixture ? '<span>Test / demo</span>' : ''}</div></div></dialog></article>`;
}
