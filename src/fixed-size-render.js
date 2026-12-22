import { beginExportTextureDetail } from './render-quality.js';
import { $renderer } from '@google/model-viewer/lib/model-viewer-base.js';
import { applyViewerCameraFraming } from './camera-framing-application.js';
import { applyVerticalLensShift } from './vertical-lens-shift.js';
import { pauseRealtimePostprocessing } from './realtime-postprocessing.js';
import {
  FixedSizeRenderError,
  hasRenderRestorationFailure,
  renderFixedSizeImage as renderFixedSizeImageCore,
} from './fixed-size-render-core.js';

export { FixedSizeRenderError, hasRenderRestorationFailure };

export function renderFixedSizeImage(viewer, options) {
  return renderFixedSizeImageCore(viewer, options, {
    beginTextureDetail: beginExportTextureDetail,
    beginPreviewEffectsPause: pauseRealtimePostprocessing,
    createCameraFramingSession(target, framing) {
      async function apply(dimensions) {
        // model-viewer rebuilds the projection in ResizeObserver, after the
        // first animation frame. Apply the correction on the following frame.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await target.updateComplete;
        await applyViewerCameraFraming(target, framing, {
          immediate: true,
          applyProjection: () => applyVerticalLensShift(target, framing.verticalShift, dimensions, framing.buildingCorrection),
        });
      }
      return { apply, restore: () => apply({}) };
    },
    readDrawingBuffer(viewer) {
      const context = viewer[$renderer]?.threeRenderer?.getContext?.();
      if (!context) return null;
      return { width: context.drawingBufferWidth, height: context.drawingBufferHeight };
    },
  });
}
