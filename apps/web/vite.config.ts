import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// Same-origin /api through the proxy: the session cookie just works and SSE needs no CORS.
const proxy = { '/api': { target: 'http://localhost:3000', changeOrigin: false } }

export default defineConfig(({ command, mode }) => {
  // Dev server only: prefill sign-in with a seeded account. Production builds get null.
  const seed = loadEnv(mode, '../..', 'SEED_').SEED_PASSWORD
  const demoLogin =
    command === 'serve' && seed ? { email: 'alice@acme.test', password: seed } : null
  return {
    plugins: [react(), tailwindcss()],
    define: { __DEMO_LOGIN__: JSON.stringify(demoLogin) },
    server: { port: 5173, strictPort: true, proxy },
    preview: { port: 5173, strictPort: true, proxy },
  }
})
