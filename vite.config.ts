import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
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
