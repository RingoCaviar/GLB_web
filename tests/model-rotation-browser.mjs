import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer as createTcpServer } from 'node:net';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { createServer } from 'vite';

const executablePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);
assert.ok(executablePath, '模型旋转回归需要 Chromium 浏览器');

// An off-origin, asymmetric triangle makes both the pivot and the direction observable.
const vertices = Buffer.alloc(36);
[0, 0, 0, 4, 0, 0, 0, 2, 1].forEach((value, index) => vertices.writeFloatLE(value, index * 4));
const fixture = {
  asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
  extensionsUsed: ['KHR_lights_punctual'],
  extensions: { KHR_lights_punctual: { lights: [{ type: 'directional', intensity: 0.5 }] } },
  cameras: [{ type: 'perspective', perspective: { yfov: 0.8, znear: 0.01 } }],
  nodes: [
    { translation: [5, 6, 7], children: [1] },
    { extensions: { KHR_lights_punctual: { light: 0 } }, children: [2, 3] },
    { mesh: 0 }, { camera: 0, translation: [2, 1, 5] },
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
  materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 0.03, 0.01, 1], metallicFactor: 0 } }],
  buffers: [{ uri: 'data:application/octet-stream;base64,' + vertices.toString('base64'), byteLength: 36 }],
  bufferViews: [{ buffer: 0, byteLength: 36, target: 34962 }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [4, 2, 1] }],
};

const port = await new Promise((resolve, reject) => {
  const probe = createTcpServer();
  probe.once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
const server = await createServer({ server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ executablePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 840 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/\/models\/[^?]*\.glb$/, (route) => route.fulfill({ json: fixture }));
  await page.route('**/__lighting-default/current', (route) => route.fulfill({
    json: { lighting: { preset: 'neutral', environmentRotationX: -25, environmentRotationY: 32 } },
  }));
  const choose = async (index) => {
    await page.locator('.recent-grid [data-model-id]').nth(index).click();
    await page.locator('#modelStatus.ready').waitFor();
  };
  const turn = (axis) => page.getByRole('button', { name: `绕 ${axis} 轴旋转 90°` }).click();
  const reset = page.getByRole('button', { name: '恢复模型原始朝向' });
  const viewer = page.locator('#modelViewer');
  const snapshot = () => viewer.evaluate(async (element) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scene = element[Object.getOwnPropertySymbols(element).find((key) => key.description === 'scene')];
    const xyz = ({ x, y, z }) => [x, y, z];
    const { theta, phi, radius } = element.getCameraOrbit();
    scene.model.updateWorldMatrix(true, true);
    const fixtures = [];
    scene.model.traverse((node) => {
      if (node.isCamera || node.isLight || node.parent?.target === node) fixtures.push(node);
    });
    return {
      size: xyz(element.getDimensions()), center: xyz(element.getBoundingBoxCenter()),
      matrix: scene.model.matrix.toArray(),
      fixtures: fixtures.sort((a, b) => a.id - b.id).flatMap((node) => node.matrixWorld.toArray()),
      camera: [theta, phi, radius, ...xyz(element.getCameraTarget()), element.getFieldOfView(), ...scene.getCamera().matrixWorld.toArray()],
      lighting: [element.environmentImage, element.skyboxImage, element.exposure, element.shadowIntensity,
        ...scene.environmentRotation.toArray(), ...scene.backgroundRotation.toArray()],
    };
  });
  function near(actual, expected) {
    assert.equal(actual.length, expected.length);
    actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-6, `${actual} ≈ ${expected}`));
  }
  const silhouetteAspect = async (source, foreground) => {
    const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let left = info.width, right = -1, top = info.height, bottom = -1;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        if (!foreground(data, (y * info.width + x) * 4)) continue;
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
    assert.ok(right > left && bottom > top, '输出应包含模型轮廓');
    return (right - left) / (bottom - top);
  };
  const pngShape = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#exportButton').click()]);
    return silhouetteAspect(await download.path(), (pixels, index) => pixels[index + 3] >= 128);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await choose(0);
  assert.ok(await reset.isDisabled(), '初始朝向应无需复位');
  await page.locator('#phiNumber').fill('90');
  await page.locator('#phiNumber').press('Tab');
  await page.locator('#resolutionPreset').selectOption('custom');
  await page.locator('#exportWidth').fill('256');
  await page.locator('#exportHeight').fill('256');
  await page.locator('#exportHeight').press('Tab');
  await page.locator('label[for="transparentToggle"]').click();
  await viewer.evaluate(async (element) => {
    element.cameraTarget = '7.2m 6.9m 7.4m';
    await element.updateComplete;
    element.jumpCameraToGoal();
    await element.updateComplete;
  });
  const start = await snapshot();
  near(start.size, [4, 2, 1]);
  near(start.center, [7, 7, 7.5]);
  assert.ok(start.fixtures.length >= 48, '应测量模型内嵌灯光、光照目标和相机');
  assert.ok(await pngShape() > 1.4, '初始 PNG 的模型应为横向');
  await turn('Z');
  const rotated = await snapshot();
  near(rotated.size, [2, 4, 1]);
  near(rotated.matrix.slice(0, 3), [0, 1, 0]);
  near(rotated.center, start.center);
  near(rotated.camera, start.camera);
  near(rotated.fixtures, start.fixtures);
  assert.deepEqual(rotated.lighting, start.lighting);
  assert.ok(await pngShape() < 0.73, 'Z 轴旋转后的 PNG 应为纵向');
  await turn('X');
  near((await snapshot()).size, [2, 1, 4]);
  await turn('Y');
  const mixed = await snapshot();
  near(mixed.size, [4, 1, 2]);
  near(mixed.matrix.slice(0, 3), [1, 0, 0]);
  near(mixed.center, start.center);
  near(mixed.camera, start.camera);
  near(mixed.fixtures, start.fixtures);
  assert.deepEqual(mixed.lighting, start.lighting);
  for (let i = 0; i < 4; i++) await turn('X');
  near((await snapshot()).matrix, mixed.matrix);
  await page.locator('#openLibrary').click();
  await choose(0);
  near((await snapshot()).matrix, mixed.matrix);
  await page.locator('#openLibrary').click();
  await choose(1);
  near((await snapshot()).matrix, start.matrix);
  await page.reload();
  await choose(0);
  near((await snapshot()).matrix, mixed.matrix);
  await reset.click();
  near((await snapshot()).matrix, start.matrix);
  assert.ok(await reset.isDisabled());
  await turn('Z');
  const presets = page.getByRole('button', { name: '预设', exact: true });
  await presets.click();
  await page.getByRole('textbox', { name: '预设名称' }).fill('侧放');
  await page.getByRole('button', { name: '保存当前参数' }).click();
  await reset.click();
  await presets.click();
  await page.getByRole('button', { name: '侧放', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('已应用「侧放」'));
  near((await snapshot()).matrix, rotated.matrix);

  // Generate model A's cover while model B is active. Intercept the save before it touches disk.
  await page.locator('#openLibrary').click();
  await choose(1);
  await page.locator('#openLibrary').click();
  assert.equal(await reset.isVisible(), false);
  await page.route('**/__thumbnail/save', (route) => route.fulfill({ json: { filename: 'cover.webp', thumbnailUrl: '/cover.webp' } }));
  await page.locator('.recent-grid [data-model-id]').first().click({ button: 'right' });
  const [request] = await Promise.all([
    page.waitForRequest('**/__thumbnail/save'), page.locator('#generateThumbnail').click(),
  ]);
  const webp = Buffer.from(request.postDataJSON().dataUrl.split(',')[1], 'base64');
  const coverAspect = await silhouetteAspect(webp, (pixels, i) => pixels[i] > pixels[i + 1] + 35 && pixels[i] > pixels[i + 2] + 35);
  assert.ok(coverAspect < 0.73, '模型封面应使用该模型保存的纵向朝向');
  await page.locator('[data-mode="sequence"]').first().click();
  assert.equal(await reset.isVisible(), false);
  assert.deepEqual(errors, []);
  console.log('模型旋转、固定相机与灯光、PNG、预设、封面和按模型记忆通过。');
} finally {
  await browser?.close();
  await server.close();
}
