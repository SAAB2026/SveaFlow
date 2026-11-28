import { useStore } from '../../core/store';
import PilotCam from './PilotCam';

// The assistant's corner figure: the streamer cam bust. In the walk view he walks in the world instead.

export default function PilotCorner({ width, height }: { width: number; height: number }) {
  const view = useStore(s => s.view);
  if (view === 'walk') return null;
  return <PilotCam width={width} height={height} />;
}
