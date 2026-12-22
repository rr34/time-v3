import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const liveClockOrigin = 'https://timev3.com'

// https://vite.dev/config/
export default defineConfig(({ mode, isPreview }) => ({
  plugins: [react()],
  server: mode === 'live' && !isPreview ? {
    proxy: {
      '^/api/(?:getimageslist/query|awim/(?:getevents|celestialinphotos|glockenspiel))(?:\\?|$)': {
        target: liveClockOrigin,
        changeOrigin: true,
        headers: { origin: liveClockOrigin },
      },
    },
  } : undefined,
}))
