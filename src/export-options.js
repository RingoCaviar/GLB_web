import {
  DEFAULT_EXPORT_QUALITY,
  EXPORT_QUALITY_STORAGE_KEY,
  ExportQualityMode,
  loadExportQuality,
  saveExportQuality,
} from './export-quality.js';

export const DEFAULT_EXPORT_OPTIONS = Object.freeze({
  width: 4096,
  height: 4096,
  resolutionPreset: '4096',
  resolutionAspect: '1:1',
  background: '#e8eaed',
  transparent: false,
  preserveShadow: false,
  exportQuality: DEFAULT_EXPORT_QUALITY,
  textureDetailMode: 'adaptive',
});

export const TEXTURE_DETAIL_STORAGE_KEY = 'glb-viewer:texture-detail:v1';
export const EXPORT_OPTIONS_STORAGE_KEY = 'glb-viewer:export-options:v1';
export const RESOLUTION_PRESETS = Object.freeze(['1024', '2048', '3072', '4096']);
export const RESOLUTION_ASPECTS = Object.freeze(['1:1', '4:3', '3:2', '16:9', '9:16', '21:9']);

function isBackgroundColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function readPreferences(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(EXPORT_OPTIONS_STORAGE_KEY) ?? 'null');
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

function clampDimension(value, maximumDimension) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return Math.min(DEFAULT_EXPORT_OPTIONS.width, maximumDimension);
  return Math.round(Math.min(Math.max(numeric, 64), maximumDimension));
}

export function aspectForDimensions(width, height) {
  let a = width;
  let b = height;
  while (b) [a, b] = [b, a % b];
  return `${width / a}:${height / a}`;
}

export function dimensionsForAspect(base, aspect) {
  const [horizontal, vertical] = aspect.split(':').map(Number);
  return {
    width: horizontal >= vertical ? base : Math.round(base * horizontal / vertical),
    height: vertical >= horizontal ? base : Math.round(base * vertical / horizontal),
  };
}

function normalizeResolution({ width, height, resolutionPreset, resolutionAspect }, maximum) {
  if (RESOLUTION_PRESETS.includes(resolutionPreset)) {
    const limit = Math.min(Number(resolutionPreset), maximum);
    const preset = RESOLUTION_PRESETS.findLast((size) => Number(size) <= limit);
    const aspect = RESOLUTION_ASPECTS.includes(resolutionAspect) ? resolutionAspect : '1:1';
    if (preset) return { ...dimensionsForAspect(Number(preset), aspect), resolutionPreset: preset, resolutionAspect: aspect };
    ({ width, height } = dimensionsForAspect(maximum, aspect));
    resolutionAspect = aspect;
  }
  const size = { width: clampDimension(width, maximum), height: clampDimension(height, maximum) };
  // 像素取整后，宽高的最简比可能与用户选定的比例不同。
  const fitted = RESOLUTION_ASPECTS.includes(resolutionAspect)
    ? dimensionsForAspect(Math.max(size.width, size.height), resolutionAspect) : null;
  const aspect = fitted?.width === size.width && fitted.height === size.height
    ? resolutionAspect : aspectForDimensions(size.width, size.height);
  return { ...size, resolutionPreset: 'custom', resolutionAspect: RESOLUTION_ASPECTS.includes(aspect) ? aspect : 'custom' };
}

function loadTextureDetail(storage) {
  try {
    const saved = storage?.getItem(TEXTURE_DETAIL_STORAGE_KEY);
    if (saved === 'base-level' || saved === 'adaptive') return saved;
    // 旧版只记录显式选择的质量档位，首次使用则没有记录。
    return saved == null && storage?.getItem(EXPORT_QUALITY_STORAGE_KEY) === ExportQualityMode.HIGH ? 'base-level' : 'adaptive';
  } catch {
    return 'adaptive';
  }
}

function saveTextureDetail(mode, storage) {
  try { storage?.setItem(TEXTURE_DETAIL_STORAGE_KEY, mode); } catch { /* optional persistence */ }
  return mode;
}

export class ExportOptions {
  constructor({ maximumDimension = 8192, storage = globalThis.localStorage } = {}) {
    this.maximumDimension = Math.max(64, Number(maximumDimension) || 8192);
    this.storage = storage;
    const saved = readPreferences(storage);
    const resolution = {
      resolutionPreset: saved.resolutionPreset === 'custom' || RESOLUTION_PRESETS.includes(saved.resolutionPreset)
        ? saved.resolutionPreset : DEFAULT_EXPORT_OPTIONS.resolutionPreset,
      resolutionAspect: saved.resolutionAspect,
      width: Number.isFinite(saved.width) ? saved.width : DEFAULT_EXPORT_OPTIONS.width,
      height: Number.isFinite(saved.height) ? saved.height : DEFAULT_EXPORT_OPTIONS.height,
    };
    this.options = {
      ...normalizeResolution(resolution, this.maximumDimension),
      background: isBackgroundColor(saved.background) ? saved.background.toLowerCase() : DEFAULT_EXPORT_OPTIONS.background,
      transparent: saved.transparent === true,
      preserveShadow: saved.transparent === true && saved.preserveShadow === true,
      exportQuality: loadExportQuality(storage),
      textureDetailMode: loadTextureDetail(storage),
    };
  }

  getSnapshot() {
    return Object.freeze({ ...this.options, maximumDimension: this.maximumDimension });
  }

  setMaximumDimension(value) {
    this.maximumDimension = Math.max(64, Number(value) || 8192);
    Object.assign(this.options, normalizeResolution(this.options, this.maximumDimension));
    return this.getSnapshot();
  }

  #remember(changes) {
    if (Object.entries(changes).some(([key, value]) => this.options[key] !== value)) {
      Object.assign(this.options, changes);
      try {
        this.storage?.setItem(EXPORT_OPTIONS_STORAGE_KEY, JSON.stringify({ ...readPreferences(this.storage), ...changes }));
      } catch { /* optional persistence */ }
    }
    return this.getSnapshot();
  }

  setResolution(resolution) {
    return this.#remember(normalizeResolution(resolution, this.maximumDimension));
  }

  setOption(name, value) {
    if (name === 'width' || name === 'height') {
      return this.setResolution({ ...this.options, [name]: value, resolutionPreset: 'custom', resolutionAspect: undefined });
    }
    if (name === 'background' && isBackgroundColor(value)) return this.#remember({ background: value.toLowerCase() });
    if (name === 'transparent') {
      const transparent = Boolean(value);
      return this.#remember({ transparent, preserveShadow: transparent && this.options.preserveShadow });
    }
    if (name === 'preserveShadow') {
      const { transparent } = this.options;
      return this.#remember({ transparent, preserveShadow: transparent && Boolean(value) });
    }
    if (name === 'exportQuality') {
      this.options.exportQuality = saveExportQuality(value, this.storage);
      const texture = this.options.exportQuality === ExportQualityMode.HIGH ? 'base-level' : 'adaptive';
      this.options.textureDetailMode = saveTextureDetail(texture, this.storage);
    } else if (name === 'textureDetailMode') {
      this.options.textureDetailMode = saveTextureDetail(value === 'base-level' ? 'base-level' : 'adaptive', this.storage);
    }
    return this.getSnapshot();
  }

  resetOption(name) {
    if (name === 'width' || name === 'height') return this.setOption(name, DEFAULT_EXPORT_OPTIONS[name]);
    if (name === 'exportQuality' || name === 'textureDetailMode') return this.setOption(name, DEFAULT_EXPORT_OPTIONS[name]);
    return this.setOption(name, DEFAULT_EXPORT_OPTIONS[name]);
  }

  getExportPlan() {
    const snapshot = this.getSnapshot();
    return Object.freeze({
      ...snapshot,
      background: snapshot.transparent ? 'transparent' : undefined,
      antiAlias: !snapshot.transparent && snapshot.exportQuality === ExportQualityMode.HIGH ? 'fxaa' : 'none',
    });
  }
}
