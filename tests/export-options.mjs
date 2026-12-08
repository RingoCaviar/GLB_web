import assert from 'node:assert/strict';
import { ExportQualityMode } from '../src/export-quality.js';
import { DEFAULT_EXPORT_OPTIONS, EXPORT_OPTIONS_STORAGE_KEY, ExportOptions } from '../src/export-options.js';

function storage(initial = null) {
  const values = new Map(initial ? [['glb-viewer:export-quality:v1', initial]] : []);
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, next) => { values.set(key, next); } };
}

const savedStorage = storage();
const options = new ExportOptions({ maximumDimension: 2048, storage: savedStorage });
assert.equal(options.getSnapshot().exportQuality, ExportQualityMode.HIGH);
assert.equal(options.getSnapshot().textureDetailMode, 'adaptive');
assert.equal(options.getExportPlan().antiAlias, 'fxaa');
assert.equal(new ExportOptions({ storage: storage(ExportQualityMode.STANDARD) }).getExportPlan().antiAlias, 'none');
assert.equal(new ExportOptions({ storage: storage(ExportQualityMode.HIGH) }).getSnapshot().textureDetailMode, 'base-level',
  '旧版只保存了高质量档时，恢复该档位选定的锐度');
assert.equal(options.setOption('width', 4096).width, 2048);
assert.equal(options.setOption('width', 'invalid').width, 2048);
assert.equal(options.setOption('height', 32).height, 64);

let snapshot = options.setOption('exportQuality', ExportQualityMode.HIGH);
assert.equal(snapshot.textureDetailMode, 'base-level');
snapshot = options.setOption('textureDetailMode', 'adaptive');
assert.equal(snapshot.textureDetailMode, 'adaptive');
const restored = new ExportOptions({ maximumDimension: 2048, storage: savedStorage });
assert.equal(restored.getSnapshot().textureDetailMode, 'adaptive');

snapshot = options.setOption('preserveShadow', true);
assert.equal(snapshot.preserveShadow, false);
snapshot = options.setOption('transparent', true);
assert.equal(options.getExportPlan().antiAlias, 'none', '透明导出使用标准采样');
assert.equal(snapshot.exportQuality, ExportQualityMode.HIGH, '透明背景应保留用户的质量偏好');
snapshot = options.setOption('preserveShadow', true);
assert.equal(snapshot.preserveShadow, true);
const reopened = new ExportOptions({ maximumDimension: 2048, storage: savedStorage });
assert.deepEqual(reopened.getSnapshot(), snapshot, '重新打开应恢复导出设置及透明背景下的阴影选择');
assert.equal(reopened.getExportPlan().background, 'transparent');
snapshot = options.setOption('transparent', false);
assert.equal(snapshot.preserveShadow, false);
assert.equal(new ExportOptions({ storage: savedStorage }).getSnapshot().transparent, false);
assert.equal(new ExportOptions({ storage: savedStorage }).getSnapshot().preserveShadow, false);

for (const [quality, texture] of [[ExportQualityMode.STANDARD, 'adaptive'], [ExportQualityMode.HIGH, 'base-level']]) {
  options.setOption('exportQuality', quality);
  assert.equal(new ExportOptions({ storage: savedStorage }).getSnapshot().textureDetailMode, texture,
    '切换质量档位自动选中的贴图锐度也应在刷新后保留');
}

const plan = options.getExportPlan();
assert.equal(plan.antiAlias, 'fxaa');
assert.equal(plan.background, undefined);

const layoutStorage = storage();
const layout = new ExportOptions({ storage: layoutStorage });
layout.setResolution({ resolutionPreset: 'custom', resolutionAspect: '21:9', width: 1024, height: 439 });
assert.equal(new ExportOptions({ storage: layoutStorage }).getSnapshot().resolutionAspect, '21:9', '应记住取整前的比例选择');
const smallerDevice = new ExportOptions({ storage: layoutStorage, maximumDimension: 800 }).getSnapshot();
assert.equal(smallerDevice.width, 800);
assert.equal(smallerDevice.resolutionAspect, 'custom', '按当前设备上限裁定尺寸后应反映实际比例');

layoutStorage.setItem(EXPORT_OPTIONS_STORAGE_KEY, JSON.stringify({ transparent: 'true', preserveShadow: true, background: ['#abcdef'] }));
assert.deepEqual(new ExportOptions({ storage: layoutStorage }).getSnapshot(), { ...DEFAULT_EXPORT_OPTIONS, maximumDimension: 8192 });
layoutStorage.setItem(EXPORT_OPTIONS_STORAGE_KEY, '{');
assert.equal(new ExportOptions({ storage: layoutStorage }).getSnapshot().transparent, false, '损坏的记录应回退到默认设置');
const unavailable = { getItem() { throw new Error('unavailable'); }, setItem() { throw new Error('unavailable'); } };
assert.equal(new ExportOptions({ storage: unavailable }).setOption('transparent', true).transparent, true);

console.log('export options tests passed');
