import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Served by the backend at /liveness/ (see okyra-backend/src/app.ts).
export default defineConfig({
  base: '/liveness/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
})
