import { randomBytes } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { preview } from '../../tests/fixtures/preview';

// Read the composited image, not a discarded WebGL back buffer. The saved camera aims at
// the magenta point; the visitor's alternate view aims at cyan. Neither is the scene center.
async function centerLandmark(page: Page, canvas: Locator) {
  const box = await canvas.boundingBox();
  if (!box) return null;
  const png = await page.screenshot({ clip: {
    x: Math.round(box.x + box.width / 2) - 8, y: Math.round(box.y + box.height / 2) - 8, width: 16, height: 16,
  } });
  return page.evaluate(async base64 => {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const { data } = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
    for (let i = 0; i < data.length; i += 4) {
      const red = data[i], green = data[i + 1], blue = data[i + 2];
      // Tone mapping lifts the weak channel (cyan can render as 153,227,226).
      if (Math.min(red, blue) > 150 && Math.min(red, blue) > green + 50) return 'magenta';
      if (Math.min(green, blue) > 150 && Math.min(green, blue) > red + 50) return 'cyan';
    }
    return null;
  }, png.toString('base64'));
}

test('a Worker share opens and restores a real reconstruction at its short address', async ({ page, request, baseURL }, info) => {
  const viewer = new URL('/', baseURL);
  viewer.searchParams.set('url', new URL('/fixture/scene.manifest.json', viewer).href);
  viewer.hash = 'camera=1,1,10,1,1,4,0,0,0,1';
  const created = await request.post('/hub/api/links', {
    headers: { Origin: viewer.origin }, maxRedirects: 0,
    data: { title: 'Synthetic stereo pair', viewerUrl: viewer.href, thumbnailBase64: preview,
      managementSecret: randomBytes(32).toString('base64url'), publicAcknowledged: true, access: 'public' },
  });
  expect(created.status()).toBe(201);
  const { id, shareUrl } = await created.json() as { id: string; shareUrl: string };
  expect(id).toMatch(/^[A-Z][a-z]+[A-Z][a-z]+$/);
  expect(shareUrl).toBe(`${viewer.origin}/s/${id}`);

  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== viewer.origin) errors.push(`Unexpected origin: ${url.origin}`);
  });
  const canvas = page.getByTestId('scene-3d').locator('canvas').first();
  const gallery = page.getByTestId('image-gallery');
  for (const visit of ['open', 'reload', 'visitor-reload']) {
    await test.step(visit, async () => {
      const visitor = visit === 'visitor-reload';
      const address = visitor ? `${shareUrl}#camera=-1,-1,10,-1,-1,4,0,0,0,1` : shareUrl;
      if (visitor) await page.goto(address);
      const document = visit === 'open' ? await page.goto(address) : await page.reload();
      expect(document?.status()).toBe(200);
      expect(document?.request().redirectedFrom()).toBeNull();
      await expect(page.locator('iframe')).toHaveCount(0);
      // The three errors (0.125, 0.25, 0.5) average to 0.292 only with the full set of tracks.
      await expect(page.locator('footer')).toContainText('Track: 2.00');
      await expect(page.locator('footer')).toContainText('Reproj Err: 0.292px');
      for (const name of ['west.jpg', 'east.jpg']) {
        await expect(gallery.getByAltText(name, { exact: true })).toBeVisible();
      }
      await expect(canvas).toBeVisible();
      await expect.poll(() => centerLandmark(page, canvas), { message: 'Expected a rendered point at the saved camera target' })
        .toBe(visitor ? 'cyan' : 'magenta');
      expect(await canvas.evaluate((element: HTMLCanvasElement) => element.getContext('webgl2')?.isContextLost())).toBe(false);
      await expect(page).toHaveURL(address);
      expect(errors).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${visit}.png`) });
    });
  }
});
