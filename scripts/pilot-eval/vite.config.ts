import { mergeConfig } from 'vite';
import base from '../../vite.config.ts';

// The app's own config with hot reload off, for bench runs: saved source files never reload a page mid-request.
export default mergeConfig(base, { server: { hmr: false } });
