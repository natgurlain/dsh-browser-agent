import { defineConfig } from 'tsdown'

/**
 * The bridge package ships TWO runtime entries: the plugin (index) and the
 * protocol module — the extension imports
 * `@natgurlain/dsh-browser-agent/protocol`, so the protocol bundle is part
 * of the published surface, not an internal module.
 */
export default defineConfig({
  // browser-preset is the `browser` agent preset's row, loaded by URL.
  // own-tools is shared by index and browser-preset (one list of tools for
  // both); an entry of its own gives it a fixed file name.
  entry: ['lib/types/index.js', 'lib/types/protocol.js', 'lib/types/browser-preset.js', 'lib/types/own-tools.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})
