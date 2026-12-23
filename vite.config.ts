import { defineConfig } from 'vite'
export default defineConfig({
  server: {
    port: 5173,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/.evidence/**', '**/release/**'] },
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.evidence/**'] },
  },
  build: { target: 'safari16' },
})
