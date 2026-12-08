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
const points = [0, 0, 0, 4, 0, 0, 0, 2, 1, -2, 0, -1, -2, 0, 2, 6, 0, -1, 6, 0, 2];
const vertices = Buffer.alloc(4 * points.length);
points.forEach((value, index) => vertices.writeFloatLE(value, index * 4));
const fixture = {
  asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
  extensionsUsed: ['KHR_lights_punctual'],
  extensions: { KHR_lights_punctual: { lights: [{ type: 'directional', intensity: 0.5 }] } },
  cameras: [{ type: 'perspective', perspective: { yfov: 0.8, znear: 0.01 } }],
  nodes: [
    { translation: [5, 6, 7], children: [1, 4] },
    { extensions: { KHR_lights_punctual: { light: 0 } }, children: [2, 3] },
    { mesh: 0 }, { camera: 0, translation: [2, 1, 5] }, { mesh: 1, name: 'BakedGroundShadow' },
  ],
  meshes: [
    { primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
    { primitives: [{ attributes: { POSITION: 1 }, material: 1, mode: 5 }] },
  ],
  materials: [
    { doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [1, 0.03, 0.01, 1], metallicFactor: 0 } },
    { alphaMode: 'BLEND', doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0, 0, 0, 0.18] } },
  ],
  buffers: [{ uri: 'data:application/octet-stream;base64,' + vertices.toString('base64'), byteLength: vertices.length }],
  bufferViews: [{ buffer: 0, byteLength: vertices.length, target: 34962 }],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [4, 2, 1] },
    { bufferView: 0, byteOffset: 36, componentType: 5126, count: 4, type: 'VEC3', min: [-2, 0, -1], max: [6, 0, 2] },
  ],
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
  const page = await browser.newPage({ viewport: { width: 1200, height: 840 }, reducedMotion: 'no-preference' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const catalog = ['A', 'B'].map((name) => ({
    id: name + '.glb', name, folderPath: '', url: '/models/' + name + '.glb', addedAt: 0,
  }));
  const showFixtureModels = async () => {
    await page.evaluate(async (entries) => {
      const { models } = await import('/src/model-library.js');
      models.splice(0, models.length, ...entries);
    }, catalog);
    await page.locator('#openLibrary').click();
  };
  await page.route('**/__thumbnail/capability', (route) => route.fulfill({ json: { writable: true } }));
  await page.route(/\/models\/[^?]*\.glb$/, (route) => route.fulfill({ json: fixture }));
  await page.route('**/__lighting-default/current', (route) => route.fulfill({
    json: { lighting: { preset: 'neutral', environmentRotationX: -25, environmentRotationY: 32 } },
  }));
  const choose = async (index) => {
    await page.locator('.recent-grid [data-model-id]').nth(index).click();
    await page.locator('#modelStatus.ready').waitFor();
  };
  const turn = (axis) => page.getByRole('button', { name: `绕 ${axis} 轴旋转 90°` }).click();
  const rotationCategory = page.getByRole('button', { name: '旋转', exact: true });
  const cameraCategory = page.getByRole('button', { name: '相机', exact: true });
  const reset = page.getByRole('button', { name: '恢复模型原始朝向' });
  const viewer = page.locator('#modelViewer');
  const readScene = () => viewer.evaluate(async (element) => {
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
      bakedShadows: [...scene.bakedShadows].map((mesh) => ({ visible: mesh.visible, matrix: mesh.matrixWorld.toArray() })),
      camera: [theta, phi, radius, ...xyz(element.getCameraTarget()), element.getFieldOfView(), ...scene.getCamera().matrixWorld.toArray()],
      lighting: [element.environmentImage, element.skyboxImage, element.exposure, element.shadowIntensity,
        ...scene.environmentRotation.toArray(), ...scene.backgroundRotation.toArray()],
    };
  });
  const snapshot = async () => {
    await page.waitForFunction(() => document.querySelector('.model-rotation').getAttribute('aria-busy') !== 'true');
    return readScene();
  };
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
  const pngShape = async (trigger = () => page.locator('#exportButton').click()) => {
    const [download] = await Promise.all([page.waitForEvent('download'), trigger()]);
    return silhouetteAspect(await download.path(), (pixels, index) => pixels[index + 3] >= 128);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await showFixtureModels();
  await choose(0);
  await page.locator('#phiNumber').fill('90');
  await page.locator('#phiNumber').press('Tab');
  await page.locator('#resolutionPreset').selectOption('custom');
  await page.locator('#exportWidth').fill('256');
  await page.locator('#exportHeight').fill('256');
  await page.locator('#exportHeight').press('Tab');
  await page.locator('label[for="transparentToggle"]').click();
  await rotationCategory.click();
  assert.ok(await reset.isDisabled(), '初始朝向应无需复位');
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
  assert.equal(start.bakedShadows.length, 1);
  assert.equal(start.bakedShadows[0].visible, false);
  assert.ok(await pngShape() > 1.4, '初始 PNG 的模型应为横向');
  const arc = await viewer.evaluate(async (element) => {
    const scene = element[Object.getOwnPropertySymbols(element).find((key) => key.description === 'scene')];
    const angles = [];
    const group = document.querySelector('.model-rotation');
    scene.model.updateWorldMatrix(true, true);
    const fixed = [scene.getCamera(), ...scene.bakedShadows];
    scene.model.traverse((node) => { if (node.isLight || node.isCamera || node.parent?.target === node) fixed.push(node); });
    const fixedMatrices = fixed.map((node) => node.matrixWorld.clone());
    const center = scene.boundingBox.getCenter(scene.model.position.clone());
    const pivot = center.clone().applyMatrix4(scene.model.matrix.clone().invert());
    let drift = 0;
    group.querySelector('[data-rotation-axis="Z"]').click();
    do {
      await new Promise(requestAnimationFrame);
      scene.model.updateWorldMatrix(true, true);
      drift = Math.max(drift, pivot.clone().applyMatrix4(scene.model.matrix).distanceTo(center));
      fixed.forEach((node, i) => node.matrixWorld.elements.forEach((value, j) => {
        drift = Math.max(drift, Math.abs(value - fixedMatrices[i].elements[j]));
      }));
      const { z, w } = scene.model.quaternion;
      angles.push(2 * Math.atan2(z, w) * 180 / Math.PI);
    } while (group.getAttribute('aria-busy') === 'true' && angles.length < 180);
    return { angles, drift };
  });
  assert.ok(arc.angles.filter((angle) => angle > 1 && angle < 89).length >= 2, '应能看到沿正 Z 轴转动的中间帧');
  assert.ok(arc.angles.every((angle, index) => !index || angle >= arc.angles[index - 1] - 1e-6), '转动应沿同一方向到达终点');
  assert.ok(arc.drift < 1e-6, '每一帧都应固定模型中心、相机、灯光与烘焙地影');
  const rotated = await snapshot();
  near(rotated.size, [2, 4, 1]);
  near(rotated.matrix.slice(0, 3), [0, 1, 0]);
  near(rotated.matrix.slice(4, 7), [-1, 0, 0]); // The top turns left in the Z icon.
  near(rotated.center, start.center);
  near(rotated.camera, start.camera);
  near(rotated.fixtures, start.fixtures);
  assert.equal(rotated.bakedShadows.length, 1);
  assert.equal(rotated.bakedShadows[0].visible, false);
  near(rotated.bakedShadows[0].matrix, start.bakedShadows[0].matrix);
  assert.deepEqual(rotated.lighting, start.lighting);
  assert.ok(await pngShape() < 0.73, 'Z 轴旋转后的 PNG 应为纵向');
  await turn('X');
  const pitched = await snapshot();
  near(pitched.size, [2, 1, 4]);
  near(pitched.matrix.slice(8, 11), [0, -1, 0]); // The front turns down in the X icon.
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
  await showFixtureModels();
  await choose(0);
  near((await snapshot()).matrix, mixed.matrix);
  await rotationCategory.click();
  await reset.click();
  near((await snapshot()).matrix, start.matrix);
  assert.ok(await reset.isDisabled());
  const order = await page.evaluate(async () => {
    const group = document.querySelector('.model-rotation');
    for (const axis of ['Z', 'X', 'Y']) group.querySelector(`[data-rotation-axis="${axis}"]`).click();
    const active = new Set();
    const deadline = performance.now() + 5000;
    while (group.getAttribute('aria-busy') === 'true') {
      if (performance.now() > deadline) throw new Error('排队的旋转未能结束');
      active.add(group.querySelector('.turning').dataset.rotationAxis);
      await new Promise(requestAnimationFrame);
    }
    return [...active];
  });
  assert.deepEqual(order, ['Z', 'X', 'Y']);
  near((await snapshot()).matrix, mixed.matrix);
  await reset.click();
  near((await snapshot()).matrix, start.matrix);
  const interrupted = await viewer.evaluate(async (element) => {
    const scene = element[Object.getOwnPropertySymbols(element).find((key) => key.description === 'scene')];
    document.querySelector('[data-rotation-axis="Z"]').click();
    document.querySelector('[data-rotation-axis="X"]').click();
    const deadline = performance.now() + 3000;
    while (scene.model.quaternion.z < 0.15) {
      if (performance.now() > deadline) throw new Error('未观察到 Z 轴转动');
      await new Promise(requestAnimationFrame);
    }
    const before = scene.model.quaternion.clone();
    document.querySelector('#resetModelRotation').click();
    return { deviation: before.angleTo(scene.model.quaternion), active: document.querySelector('#resetModelRotation').classList.contains('turning') };
  });
  assert.ok(interrupted.deviation < 1e-6 && interrupted.active, '中途复位应从当前可见的姿态开始');
  near((await snapshot()).matrix, start.matrix);
  assert.ok(await pngShape(() => page.evaluate(() => {
    document.querySelector('[data-rotation-axis="Z"]').click();
    document.querySelector('#exportButton').click();
  })) < 0.73, '旋转中导出应采用最后请求的完整 90° 姿态');
  near((await snapshot()).matrix, rotated.matrix);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await viewer.evaluate((element) => {
    document.querySelector('#resetModelRotation').click();
    const original = element.getDimensions().x;
    document.querySelector('[data-rotation-axis="Z"]').click();
    return [original, element.getDimensions().x, document.querySelector('.model-rotation').getAttribute('aria-busy')];
  });
  near(reduced.slice(0, 2), [4, 2]);
  assert.equal(reduced[2], 'false');
  await reset.click();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await cameraCategory.click();
  const radiusInput = page.locator('#radiusNumber');
  const originalRadius = await radiusInput.inputValue();
  await radiusInput.fill('0.8');
  await radiusInput.press('Tab');
  await viewer.evaluate(async (element) => { await element.updateComplete; element.jumpCameraToGoal(); });
  const closeup = await snapshot();
  near([closeup.camera[2]], [0.8]);
  await rotationCategory.click();
  await turn('Y');
  const yawed = await snapshot();
  near(yawed.matrix.slice(8, 11), [1, 0, 0]); // The front turns right in the Y icon.
  near(yawed.camera, closeup.camera);
  const track = await page.locator('#radiusRange').evaluate((range) => [
    parseFloat(range.style.getPropertyValue('--range-progress')),
    (range.valueAsNumber - Number(range.min)) * 100 / (Number(range.max) - Number(range.min)),
  ]);
  near([track[0]], [track[1]]);
  await reset.click();
  await cameraCategory.click();
  await radiusInput.fill(originalRadius);
  await radiusInput.press('Tab');
  await rotationCategory.click();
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
  await page.evaluate(() => {
    const key = 'glb-viewer:parameter-presets:v1';
    const [legacy] = JSON.parse(localStorage.getItem(key));
    delete legacy.modelRotation;
    localStorage.setItem(key, JSON.stringify([{ ...legacy, name: '旧取景' }]));
  });
  await presets.click();
  await page.getByRole('button', { name: '旧取景', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('已应用「旧取景」'));
  near((await snapshot()).matrix, start.matrix);
  await turn('Z');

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

  // A late material from a previous selection must never apply its saved pose to the new model.
  await page.reload();
  await showFixtureModels();
  await viewer.evaluate((element) => {
    element.addEventListener('load', () => {
      const material = element.model.materials[0];
      const loaded = material.ensureLoaded();
      material.ensureLoaded = async () => {
        await loaded;
        await new Promise((resolve) => { window.releaseInterruptedMaterial = resolve; });
      };
    }, { once: true });
  });
  const cards = page.locator('.recent-grid [data-model-id]');
  await cards.first().click();
  await page.waitForFunction(() => typeof window.releaseInterruptedMaterial === 'function');
  await page.locator('#openLibrary').dispatchEvent('click');
  await cards.nth(1).dispatchEvent('click');
  await page.locator('#modelStatus.ready').waitFor();
  await rotationCategory.click();
  await turn('Y');
  const current = await snapshot();
  await page.evaluate(() => window.releaseInterruptedMaterial());
  near((await snapshot()).matrix, current.matrix);
  assert.equal((await page.locator('#modelStatus.ready').textContent()).trim(), 'B');
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.evaluate(() => {
      document.querySelector('[data-rotation-axis="X"]').click();
      location.reload();
    }),
  ]);
  await showFixtureModels();
  await choose(1);
  near((await snapshot()).size, [1, 4, 2]);
  assert.deepEqual(errors, []);
  console.log('旋转动画、排队和中断、减少动态效果、固定相机与灯光、PNG、预设、封面和朝向记忆通过。');
} finally {
  await browser?.close();
  await server.close();
}
