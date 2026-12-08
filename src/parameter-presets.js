import { sanitizeSharedCameraFraming } from './shared-camera-framing.js';

const STORAGE_KEY = 'glb-viewer:parameter-presets:v1';

function isPreset(entry) {
  if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) return false;
  const { camera, output, studio, modelId, variant } = entry;
  return typeof modelId === 'string'
    && (variant === null || typeof variant === 'string')
    && sanitizeSharedCameraFraming(camera) !== null
    && Number.isFinite(camera.radius) && camera.radius > 0
    && Number.isFinite(camera.boundsDiagonal) && camera.boundsDiagonal > 0
    && Array.isArray(camera.targetOffset) && camera.targetOffset.length === 3
    && camera.targetOffset.every(Number.isFinite)
    && Number.isFinite(output?.width) && Number.isFinite(output?.height)
    && /^#[0-9a-f]{6}$/i.test(output.background)
    && studio?.lighting && studio.postprocessing && Array.isArray(studio.materials)
    && studio.materials.every((material) => typeof material?.name === 'string' && material.values);
}

function readPresets() {
  const entries = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
  return Array.isArray(entries) ? entries.filter(isPreset) : [];
}

export const parameterPresetTrigger = `
  <button class="settings-category-button" id="parameterPresetToggle" type="button" popovertarget="parameterPresets" disabled>
    预设<i class="parameter-preset-chevron" aria-hidden="true"></i>
  </button>`;

export const parameterPresetPanel = `
  <section class="parameter-presets" id="parameterPresets" popover aria-label="参数预设" aria-describedby="parameterPresetDescription">
    <p class="parameter-preset-description" id="parameterPresetDescription">保存当前模型朝向、取景、灯光、材质和导出设置。<br>点击预设名称即可应用。</p>
    <p class="parameter-preset-empty" id="parameterPresetEmpty">还没有预设。</p>
    <ul class="parameter-preset-list" id="parameterPresetList" aria-label="已保存的预设" hidden></ul>
    <form class="parameter-preset-form">
      <label for="parameterPresetName">预设名称</label>
      <div>
        <input id="parameterPresetName" maxlength="60" required autocomplete="off">
        <button type="submit" aria-label="保存当前参数">保存</button>
      </div>
      <p id="parameterPresetStatus" role="status"></p>
    </form>
  </section>`;

export function bindParameterPresetPanel({ capture, apply, onSaved }) {
  const trigger = document.querySelector('#parameterPresetToggle');
  const panel = document.querySelector('#parameterPresets');
  const list = panel.querySelector('#parameterPresetList');
  const empty = panel.querySelector('#parameterPresetEmpty');
  const form = panel.querySelector('form');
  const input = form.querySelector('input');
  const status = form.querySelector('[role="status"]');

  function showStatus(message, kind = 'error') {
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function positionPanel() {
    if (!panel.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect();
    const edge = 12;
    const below = window.innerHeight - anchor.bottom - edge;
    const above = anchor.top - edge;
    const placeAbove = below < 260 && above > below;
    panel.style.maxHeight = `${Math.min(360, (placeAbove ? above : below) - 6)}px`;
    const left = Math.max(edge, Math.min(anchor.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - edge));
    panel.style.left = `${left}px`;
    panel.style.top = `${placeAbove ? anchor.top - 6 - panel.offsetHeight : anchor.bottom + 6}px`;
  }

  function renderList(entries) {
    list.replaceChildren(...entries.map((preset) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = preset.name;
      button.addEventListener('click', () => {
        panel.hidePopover();
        apply(preset);
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '删除';
      remove.setAttribute('aria-label', `删除预设「${preset.name}」`);
      remove.addEventListener('click', () => {
        if (!window.confirm(`删除预设「${preset.name}」？`)) return;
        let remaining;
        try {
          remaining = readPresets().filter((entry) => entry.name !== preset.name);
          localStorage.setItem(STORAGE_KEY, JSON.stringify(remaining));
        } catch {
          showStatus('无法删除预设。请检查浏览器存储后重试。');
          return;
        }
        status.textContent = '';
        renderList(remaining);
        showStatus(`已删除「${preset.name}」。`, 'success');
        (list.querySelector('button') ?? input).focus();
      });
      item.append(button, remove);
      return item;
    }));
    empty.hidden = entries.length > 0 || !!status.textContent;
    list.hidden = entries.length === 0;
  }
  panel.addEventListener('beforetoggle', ({ newState }) => {
    if (newState !== 'open') return;
    status.textContent = '';
    try {
      renderList(readPresets());
    } catch {
      showStatus('无法读取预设。请检查浏览器存储后重试。');
      renderList([]);
    }
  });
  panel.addEventListener('toggle', ({ newState }) => {
    if (newState !== 'open' || !panel.matches(':popover-open')) return;
    positionPanel();
    if (!panel.contains(document.activeElement)) {
      (list.querySelector('button') ?? input).focus({ preventScroll: true });
    }
  });
  window.addEventListener('resize', positionPanel);
  document.addEventListener('scroll', positionPanel, { capture: true, passive: true });
  new ResizeObserver(positionPanel).observe(panel);

  input.addEventListener('input', () => { status.textContent = ''; });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) {
      showStatus('请输入预设名称。');
      input.focus();
      return;
    }
    try {
      const entries = readPresets();
      if (entries.some((entry) => entry.name === name)) {
        showStatus('这个名称已使用，请换一个名称。');
        input.focus();
        return;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify([{ ...capture(), name }, ...entries]));
    } catch {
      showStatus('无法保存预设。请检查浏览器存储后重试。');
      return;
    }
    form.reset();
    panel.hidePopover();
    onSaved(name);
  });

  return {
    setAvailable(available) {
      if (!available) panel.hidePopover();
      trigger.disabled = !available;
    },
    close: () => panel.hidePopover(),
  };
}
