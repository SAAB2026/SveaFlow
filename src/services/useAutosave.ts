import { useEffect } from 'react';
import { startAutosave } from './autosave';

/** Brings back the project this browser worked on last and keeps saving the open one while the app runs. */
export function useAutosave() {
  useEffect(() => startAutosave(), []);
}
