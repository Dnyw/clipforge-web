import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/clipforge-web/',
  build: { manifest: 'asset-manifest.json' },
})