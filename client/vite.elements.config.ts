import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// Builds self-contained Web Components (<x-svelte-display> and <x-svelte-shell>)
// into dist/x-svelte-elements.js alongside the standalone PWA bundle.
export default defineConfig({
  plugins: [
    svelte({
      configFile: false,
      compilerOptions: {
        customElement: true,
      },
    }),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    assetsInlineLimit: 100000,
    lib: {
      entry: 'src/elements/index.ts',
      name: 'XSvelteElements',
      formats: ['es'],
      fileName: () => 'x-svelte-elements.js',
    },
  },
})
