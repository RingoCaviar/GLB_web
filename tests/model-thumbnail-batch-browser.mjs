import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const candidates = process.platform === 'win32' ? [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
] : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
const executablePath = candidates.find(fs.existsSync);
assert.ok(executablePath, '批量模型封面回归需要 Chrome 或 Edge');

const server = await createServer({ server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/src/environment-presets.generated.js'] } } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath, headless: true, args: ['--use-angle=swiftshader', '--enable-webgl'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let saves = 0;
  await page.route('**/__thumbnail/save', async (route) => {
    saves++;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: `batch-${saves}.cover.webp`, thumbnailUrl: `/batch-${saves}.cover.webp` }) });
  });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });

  const cards = page.locator('.recent-grid [data-model-id]');
  await cards.nth(0).click({ modifiers: ['Shift'] });
  await cards.nth(1).click({ modifiers: ['Shift'] });
  await cards.nth(0).dispatchEvent('contextmenu', { clientX: 240, clientY: 320 });
  assert.equal(await page.locator('#generateThumbnail').textContent(), '为已选 2 个生成缩略图');
  await page.locator('#generateThumbnail').click();
  assert.equal(await page.locator('#thumbnailBatchTotal').textContent(), '2');
  await page.locator('[name="thumbnailOverwrite"][value="all"]').check();
  await page.locator('#thumbnailBatchStart').click();
  await page.waitForFunction(() => document.querySelector('#thumbnailBatchCurrent')?.textContent?.includes('全部模型封面生成完成'), null, { timeout: 120000 });
  assert.equal(saves, 2, '多选的两个模型应串行生成封面');
  await page.locator('#thumbnailBatchStop').click();

  const folder = page.locator('[data-thumbnail-folder="胰岛素笔"]');
  assert.equal(await folder.locator('.thumbnail img').count(), 1, '已有模型封面的文件夹应显示缩略图');
  const cover = new URL(await folder.locator('.thumbnail img').getAttribute('src'), page.url());
  if (cover.pathname === '/__thumbnail/file') {
    assert.match(cover.searchParams.get('modelId'), /^胰岛素笔\/.+\.glb$/i, '服务返回的封面应属于该文件夹内的模型');
  } else {
    assert.match(cover.pathname, /\.cover\.webp$/, '文件夹缩略图应使用模型封面');
  }
  assert.equal(await folder.locator('.folder-preview-label').textContent(), '文件夹', '封面上应明确标识文件夹');
  await folder.dispatchEvent('contextmenu', { clientX: 240, clientY: 320 });
  assert.equal(await page.locator('#generateThumbnail').textContent(), '递归生成此文件夹封面');
  await page.locator('#generateThumbnail').click();
  assert.ok(Number(await page.locator('#thumbnailBatchTotal').textContent()) > 0, '文件夹右键应收集后代模型');
  console.log('批量模型封面浏览器测试通过');
} finally {
  await browser?.close();
  await server.close();
}
