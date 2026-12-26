import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const liveClockOrigin = 'https://timev3.com'

// https://vite.dev/config/
export default defineConfig(({ mode, isPreview }) => ({
  plugins: [react()],
  server: {
    proxy: {
      '^/api/clock-app\\.webmanifest(?:\\?|$)': {
        target: 'http://127.0.0.1:5000',
        rewrite: (path) => path.replace(/^\/api/u, ''),
      },
      ...(mode === 'live' && !isPreview ? {
        '^/api/(?:clock-directory|getimageslist/query|awim/(?:getevents|celestialinphotos|glockenspiel))(?:\\?|$)': {
          target: liveClockOrigin,
          changeOrigin: true,
          headers: { origin: liveClockOrigin },
        },
      } : {}),
    },
  },
}))
