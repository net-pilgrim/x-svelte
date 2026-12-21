import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [svelte({ configFile: false })],
  server: {
    port: 5173,
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:6080',
        ws: true,
      },
      '/api': {
        target: 'http://127.0.0.1:6080',
      },
    },
  },
})
