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
          // Shared vendor chunks for what the first frame needs. Only top-level packages match (copies nested under
          // other packages, such as the XR emulator's own three, stay with their lazy importer), and the exporters
          // and CAD-only loaders load with the features that use them.
          groups: [
            { name: 'three', test: /^(?:(?!node_modules).)*node_modules[\/](?!three[\/]examples[\/]jsm[\/](?:exporters|loaders[\/](?:OBJ|STL)Loader))(three|@react-three|three-stdlib|troika-[^\/]*|maath|camera-controls|meshline|stats-gl|@monogrid)[\/]/, priority: 20 },
            { name: 'react', test: /^(?:(?!node_modules).)*node_modules[\/](react|react-dom|scheduler)[\/]/, priority: 10 },
          ],
        },
      },
    },
  },
})
