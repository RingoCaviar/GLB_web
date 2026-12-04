import { defineConfig } from 'vite';
import { modelMetadataPlugin } from './scripts/model-metadata-plugin.mjs';
import { thumbnailPlugin } from './scripts/thumbnail-middleware.mjs';
import { sequencePlugin } from './scripts/sequence-middleware.mjs';
import { lightingDefaultPlugin } from './scripts/lighting-default-middleware.mjs';
import { environmentManifestPlugin } from './scripts/environment-manifest-plugin.mjs';

export default defineConfig({
  plugins: [environmentManifestPlugin(), modelMetadataPlugin(), thumbnailPlugin(), sequencePlugin(), lightingDefaultPlugin()],
  optimizeDeps: {
    // Prebundle the viewer and its shared dependencies together from the first request.
    include: ['@google/model-viewer', '@google/model-viewer/lib/model-viewer-base.js', '@google/model-viewer-effects', 'three'],
  },
  server: {
    // Returning LAN clients must revalidate module imports when a prebundle is rebuilt.
    headers: { 'Cache-Control': 'no-cache' },
    watch: {
      // Generated covers are refreshed by the page from the save response.
      // Ignoring them prevents a thumbnail write from reloading the studio.
      ignored: ['**/*.cover.webp'],
    },
  },
  preview: { headers: {} },
});
