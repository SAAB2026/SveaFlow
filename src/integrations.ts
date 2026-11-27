import { useStore } from './core/store';
import { registerCommand } from './nav/goTo';
import { useSimStore } from './sim/simStore';
import { useLens, nextLens, availableLenses } from './render/look/lensStore';
import { openPresets } from './ui/PresetGallery';

// Connects independently built systems to the shared command palette.
registerCommand('sim', () => useSimStore.getState().toggle());
registerCommand('lenses', () => {
  const { lens, setLens } = useLens.getState();
  setLens(nextLens(lens, availableLenses(useStore.getState().project)));
});
registerCommand('presets', () => openPresets());
