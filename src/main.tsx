import './services/freshStart';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import Crash from './ui/Crash';
import './integrations';
import { useStore } from './core/store';

if (import.meta.env.DEV) (window as unknown as { __svea: typeof useStore }).__svea = useStore;

createRoot(document.getElementById('root')!).render(<StrictMode><Crash><App /></Crash></StrictMode>);
