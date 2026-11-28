import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { jarvisApi } from './server/jarvis/vite-plugin.ts'

// https://vite.dev/config/
export default defineConfig({
  // jarvisApi serves /api/jarvis/* (pilot assistant) with keys kept server-side.
  plugins: [react(), jarvisApi()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\/](three|@react-three|three-stdlib|troika-[^\/]*|maath|camera-controls|meshline|stats-gl|@monogrid)[\/]/, priority: 20 },
            { name: 'react', test: /node_modules[\/](react|react-dom|scheduler)[\/]/, priority: 10 },
          ],
        },
      },
    },
  },
})
