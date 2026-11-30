import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  root: 'src/admin',
  build: {
    outDir: '../../public/dist',
    emptyOutDir: true,
    rollupOptions: { input: { index: 'src/admin/index.html', owner: 'src/admin/owner.html' } },
  },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/uploads': 'http://localhost:3000',
    },
  },
})
