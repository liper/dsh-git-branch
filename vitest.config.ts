import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/** The 0.4 primitives bundle registers itself on window.__ModuleLoader__ and
 * cannot execute under Node — tests substitute a plain module. */
const primitivesStub = fileURLToPath(new URL('./tests/stubs/ui-primitives.ts', import.meta.url))

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      '@deepseek-ai/dsh-client-ui-primitives/client': primitivesStub,
      '@deepseek-ai/dsh-client-ui-primitives': primitivesStub,
    },
  },
  test: {
    include: ['tests/**/*.spec.ts'],
    environment: 'node',
    // The client suites import host UI packages whose lib pulls .module.css;
    // left external, Node itself would choke on the extension.
    server: {
      deps: {
        inline: [/@deepseek-ai\//],
      },
    },
  },
})
