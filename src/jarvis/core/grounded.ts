import type { Id, Project } from '../../core/types';
import { norm, resolveAsset } from '../../ai/parse';

// The catalogue lookup scores loosely, so a request for something the catalogue does not have ("a crane on the
// roof") can land on an unrelated item through a shared small word. An asset counts as asked for only when one
// of the request's own words (or a pair of them) names that same asset on its own.

const SMALL = new Set([
  'a', 'an', 'the', 'on', 'in', 'at', 'to', 'of', 'for', 'by', 'near', 'next', 'beside', 'with', 'and', 'or', 'into', 'onto',
  'from', 'up', 'over', 'under', 'top', 'side', 'front', 'back', 'left', 'right', 'here', 'there', 'this', 'that', 'it', 'its',
  'me', 'us', 'we', 'you', 'can', 'could', 'would', 'will', 'please', 'let', 'lets', 'just', 'now', 'new', 'another', 'some',
  'place', 'put', 'add', 'fit', 'set', 'install', 'drop', 'make', 'create', 'build', 'get', 'move', 'bring', 'keep', 'without',
  'corridor', 'aisle', 'clear', 'free', 'space', 'room', 'spot', 'area', 'zone', 'one', 'two', 'three', 'four', 'five',
  'nära', 'vid', 'en', 'ett', 'placera', 'lägg', 'ställ', 'till',
]);

export function assetGrounded(text: string, assetId: Id, project: Project): boolean {
  const words = norm(text).split(' ').filter(w => w && !SMALL.has(w) && !/^\d/.test(w) && w.length > 1);
  for (let k = 0; k < words.length; k++) {
    if (resolveAsset(words[k], project)?.id === assetId) return true;
    if (k + 1 < words.length && resolveAsset(`${words[k]} ${words[k + 1]}`, project)?.id === assetId) return true;
  }
  return false;
}
