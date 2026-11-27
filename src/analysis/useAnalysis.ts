import { useMemo } from 'react';
import { useStore } from '../core/store';
import { findConflicts, type Conflict } from './checks';
import { layoutMetrics, type LayoutMetrics } from './metrics';

/** Conflicts and metrics for the current project, recomputed only when the project changes. */
export function useAnalysis(): { conflicts: Conflict[]; metrics: LayoutMetrics } {
  const project = useStore(s => s.project);
  return useMemo(() => {
    const conflicts = findConflicts(project);
    return { conflicts, metrics: layoutMetrics(project, conflicts) };
  }, [project]);
}
