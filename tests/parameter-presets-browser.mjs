import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer as createTcpServer } from 'node:net';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const executablePath = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync);
assert.ok(executablePath, '预设浏览器回归需要 Chrome、Edge 或 Chromium');

function fixture({ scale, otherMaterial, variant }) {
  const positions = Buffer.alloc(36);
  [-1, 0, -1, 1, 0, -1, 0, 1, 1].forEach((value, index) => positions.writeFloatLE(value * scale, index * 4));
  const primitive = (material) => ({ attributes: { POSITION: 0 }, material });
  const first = primitive(0);
  if (variant) first.extensions = { KHR_materials_variants: { mappings: [{ material: 1, variants: [0] }] } };
  return {
    asset: { version: '2.0' },
    ...(variant && {
      extensionsUsed: ['KHR_materials_variants'],
      extensions: { KHR_materials_variants: { variants: [{ name: variant }] } },
    }),
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [first, primitive(1)] }],
    materials: [
      { name: '纸盒', pbrMetallicRoughness: { roughnessFactor: 0.8 } },
      { name: otherMaterial, pbrMetallicRoughness: { roughnessFactor: 0.9 } },
    ],
    buffers: [{ uri: `data:application/octet-stream;base64,${positions.toString('base64')}`, byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36, target: 34962 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-scale, 0, -scale], max: [scale, scale, scale] }],
  };
}

const port = await new Promise((resolve, reject) => {
  const probe = createTcpServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
const server = await createServer({ server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    executablePath, headless: true, args: ['--use-angle=swiftshader', '--enable-webgl', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/__lighting-default/current', (route) => route.fulfill({
    json: { lighting: { preset: 'neutral' }, writable: false },
  }));
  let largeModel = false;
  await page.route(/\/models\/[^?]*\.glb$/, (route) => route.fulfill({
    json: largeModel
      ? fixture({ scale: 2, otherMaterial: '另一个材质' })
      : fixture({ scale: 1, otherMaterial: '原有材质', variant: '亮面' }),
  }));
  const open = page.getByRole('button', { name: '预设', exact: true });
  const panel = page.getByRole('region', { name: '参数预设' });
  const description = panel.getByText(/点击预设名称即可应用/);
  const save = async (name) => {
    await open.click();
    await description.waitFor();
    await page.getByRole('textbox', { name: '预设名称' }).fill(name);
    await page.getByRole('button', { name: '保存当前参数' }).click();
    await page.waitForFunction((value) => document.querySelector('#message').textContent.includes(`已保存「${value}」`), name);
  };
  const apply = async (name) => {
    await open.click();
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForFunction((value) => document.querySelector('#message').textContent.includes(`已应用「${value}」`), name);
  };
  const choose = async (index) => {
    await page.locator('.recent-grid [data-model-id]').nth(index).click();
    await page.locator('#modelStatus.ready').waitFor();
  };
  const setNumber = async (selector, value) => {
    await page.locator(selector).fill(String(value));
    await page.locator(selector).press('Tab');
  };
  const materialValue = () => page.locator('[data-number="materialRoughness"]').inputValue();
  const cameraTarget = () => page.locator('model-viewer').evaluate((viewer) => {
    const { x, y, z } = viewer.getCameraTarget();
    return [x, y, z];
  });
  const panCamera = (x, y, z) => page.locator('model-viewer').evaluate(async (viewer, target) => {
    viewer.cameraTarget = target.map((value) => `${value}m`).join(' ');
    await viewer.updateComplete;
    viewer.jumpCameraToGoal();
    await viewer.updateComplete;
  }, [x, y, z]);
  const assertCameraTarget = async (expected) => {
    const actual = await cameraTarget();
    assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 0.001), `${actual} ≈ ${expected}`);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await choose(0);
  const initialRadius = Number(await page.locator('#radiusNumber').inputValue());
  const radius = 0.5;
  await setNumber('#fovNumber', 36);
  await setNumber('#thetaNumber', 45);
  await setNumber('#verticalShiftNumber', 10);
  await page.locator('#buildingCorrection').check();
  const initialTarget = await cameraTarget();
  await panCamera(initialTarget[0] + 0.1, initialTarget[1] + 0.15, initialTarget[2] + 0.75);
  await setNumber('#radiusNumber', radius);
  assert.equal(Number(await page.locator('#radiusNumber').inputValue()), radius);
  const savedTarget = await cameraTarget();
  await page.locator('#resolutionPreset').selectOption('1024');
  await page.locator('#resolutionAspect').selectOption('4:3');
  await page.locator('#backgroundColor').fill('#aabbcc');
  await page.locator('#exportAdvanced > summary').click();
  await page.locator('#exportQuality').selectOption('standard');
  await page.locator('#textureDetailMode').selectOption('base-level');
  await page.locator('#exportAdvanced > summary').click();
  await page.locator('#settings-toggle-lighting').click();
  const hdri = page.locator('[data-environment-preset]:not([data-environment-preset="neutral"])').first();
  await page.locator('#environmentPickerToggle').click();
  await hdri.click();
  await page.locator('#environmentDialog').waitFor({ state: 'hidden' });
  const savedEnvironment = await page.locator('model-viewer').evaluate((viewer) => viewer.environmentImage);
  assert.match(savedEnvironment, /\.hdr$/);
  await setNumber('[data-number="studioExposure"]', 1.6);
  await page.locator('#settings-toggle-post').click();
  await page.locator('#realtimeSmaa').uncheck();
  await page.locator('#realtimeSsaoStrength').fill('0');
  await page.locator('#settings-toggle-material').click();
  await page.locator('#appearanceVariantToggle').click();
  await page.getByRole('option', { name: /亮面/ }).click();
  await setNumber('[data-number="materialRoughness"]', 0.36);
  await save('首选取景');

  await open.click();
  await page.getByRole('button', { name: '首选取景', exact: true }).waitFor();
  const nameInput = page.getByRole('textbox', { name: '预设名称' });
  await nameInput.fill(' 首选取景 ');
  await nameInput.press('Enter');
  await page.waitForFunction(() => document.querySelector('#parameterPresetStatus').textContent.includes('名称已使用'));
  await page.keyboard.press('Escape');
  await page.locator('#settings-toggle-camera').click();
  await setNumber('#thetaNumber', -40);
  await panCamera(...initialTarget);
  await setNumber('#radiusNumber', initialRadius);
  await page.locator('#resolutionPreset').selectOption('2048');
  await page.locator('#transparentToggle').check();
  await page.locator('#preserveShadowToggle').check();
  await page.locator('#settings-toggle-lighting').click();
  await page.locator('#environmentPickerToggle').click();
  await page.locator('[data-environment-preset="neutral"]').click();
  await page.locator('#environmentDialog').waitFor({ state: 'hidden' });
  await setNumber('[data-number="studioExposure"]', 1.6);
  await page.locator('#settings-toggle-material').click();
  await page.locator('#appearanceVariantToggle').click();
  await page.getByRole('option', { name: /原始外观/ }).click();
  await setNumber('[data-number="materialRoughness"]', 0.61);
  await save('透明出图');
  await apply('首选取景');
  assert.equal(await page.locator('#thetaNumber').inputValue(), '45');
  assert.equal(await page.locator('#fovNumber').inputValue(), '36');
  await assertCameraTarget(savedTarget);
  assert.equal(Number(await page.locator('#radiusNumber').inputValue()), radius, '距离按已恢复的平移目标校验');
  assert.equal(await page.locator('#verticalShiftNumber').inputValue(), '10');
  assert.equal(await page.locator('#buildingCorrection').isChecked(), true);
  assert.equal(await page.locator('#transparentToggle').isChecked(), false);
  assert.equal(await page.locator('#backgroundColor').inputValue(), '#aabbcc');
  assert.equal(await page.locator('#exportQuality').inputValue(), 'standard');
  assert.equal(await page.locator('#textureDetailMode').inputValue(), 'base-level');
  assert.equal(await page.locator('#appearanceVariantName').textContent(), '亮面');
  assert.equal(Number(await materialValue()), 0.36);
  assert.match(await page.locator('#exportFooterSummary').textContent(), /1024 × 768/);

  // 让后面的跨模型用例在新页面首次加载预设的 HDRI。
  await page.locator('#settings-toggle-lighting').click();
  await page.locator('#resetLighting').click();
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.locator('#studioExposure').evaluate((range) => {
      range.value = '1.25';
      range.dispatchEvent(new Event('input', { bubbles: true }));
      location.reload();
    }),
  ]);
  await choose(0);
  assert.equal(await page.locator('#studioExposure').inputValue(), '1.25', '编辑光照后立即刷新也应记住最后一次修改');
  assert.equal(await page.locator('#resolutionPreset').inputValue(), '1024');
  assert.equal(await page.locator('#resolutionAspect').inputValue(), '4:3');
  assert.equal(await page.locator('#backgroundColor').inputValue(), '#aabbcc');
  assert.equal(await page.locator('#exportQuality').inputValue(), 'standard');
  assert.equal(await page.locator('#textureDetailMode').inputValue(), 'base-level');
  await apply('透明出图');
  assert.equal(await page.locator('#thetaNumber').inputValue(), '-40');
  assert.equal(await page.locator('#transparentToggle').isChecked(), true);
  assert.equal(await page.locator('#preserveShadowToggle').isChecked(), true);
  await assertCameraTarget(initialTarget);
  await page.locator('#settings-toggle-material').click();
  assert.equal(await page.locator('#appearanceVariantName').textContent(), '原始外观');
  assert.equal(Number(await materialValue()), 0.61);
  await page.locator('#settings-toggle-lighting').click();
  assert.equal(Number(await page.locator('[data-number="studioExposure"]').inputValue()), 1.6);
  await page.locator('#settings-toggle-post').click();
  assert.equal(await page.locator('#realtimeSmaa').isChecked(), false);
  assert.equal(await page.locator('#realtimeSsaoStrength').inputValue(), '0');

  largeModel = true;
  await page.locator('#openLibrary').click();
  await choose(1);
  const largeInitialTarget = await cameraTarget();
  await page.locator('#settings-toggle-material').click();
  await page.locator('#materialSelect').selectOption({ label: '2. 另一个材质' });
  await setNumber('[data-number="materialRoughness"]', 0.65);
  let allowEnvironment;
  const environmentGate = new Promise((resolve) => { allowEnvironment = resolve; });
  await page.route((url) => url.pathname === savedEnvironment, async (route) => {
    await environmentGate;
    await route.continue();
  });
  const environmentRequest = page.waitForRequest((request) => new URL(request.url()).pathname === savedEnvironment);
  const applying = apply('首选取景');
  try {
    await environmentRequest;
    assert.match(await page.locator('#message').textContent(), /正在应用/);
    assert.equal(await page.locator('#exportButton').isDisabled(), true, 'HDRI 就绪后才可导出');
  } finally {
    allowEnvironment();
    await applying;
  }
  assert.match(await page.locator('#message').textContent(), /未匹配.*外观变体/);
  assert.equal(Number(await materialValue()), 0.65, '未匹配的材质保留当前值');
  await page.locator('#materialSelect').selectOption({ label: '1. 纸盒' });
  assert.equal(Number(await materialValue()), 0.36, '同名材质恢复已保存的参数');
  assert.ok(Math.abs(Number(await page.locator('#radiusNumber').inputValue()) / radius - 2) < 0.01, '距离按模型大小调整');
  await assertCameraTarget(savedTarget.map((value, index) => largeInitialTarget[index] + 2 * (value - initialTarget[index])));

  await page.locator('#themeToggle').click();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 850 });
    await open.click();
    await description.waitFor();
    await page.waitForFunction((viewportWidth) => {
      const { left, right, width } = document.querySelector('#parameterPresets').getBoundingClientRect();
      return width > 0 && width <= 320 && left >= 0 && right <= viewportWidth;
    }, width);
    const bounds = await panel.boundingBox();
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 850);
    if (process.env.PRESET_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.PRESET_SCREENSHOT_DIR}/presets-${width}.png` });
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);
  }
  const deletePreset = async (name, confirm) => {
    const dialogPending = page.waitForEvent('dialog');
    const clicking = panel.getByRole('button', { name: `删除预设「${name}」`, exact: true }).click();
    const dialog = await dialogPending;
    assert.equal(dialog.message(), `删除预设「${name}」？`);
    if (confirm) await dialog.accept();
    else await dialog.dismiss();
    await clicking;
  };
  await open.click();
  await deletePreset('透明出图', false);
  assert.equal(await panel.getByRole('button', { name: '透明出图', exact: true }).isVisible(), true);
  await deletePreset('透明出图', true);
  const receipt = panel.locator('[role="status"]');
  assert.equal(await receipt.getAttribute('data-kind'), 'success');
  assert.equal(await receipt.textContent(), '已删除「透明出图」。');
  assert.equal(await page.locator('#transparentToggle').isChecked(), false);
  await page.reload();
  await choose(0);
  await open.click();
  assert.equal(await panel.getByRole('button', { name: '透明出图', exact: true }).count(), 0);
  await deletePreset('首选取景', true);
  await panel.getByText('还没有预设。').waitFor();
  assert.deepEqual(errors, []);
  console.log('parameter presets browser tests passed');
} finally {
  await browser?.close();
  await server.close();
}
