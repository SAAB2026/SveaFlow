import type { Project, ViewMode } from '../core/types';
import { parseCommand, type Intent } from './parse';

/** What the user is looking at when they type: the site view reads building and route commands first. */
export interface InterpretContext { view?: ViewMode }

/**
 * Turns a typed request into a layout intent. Planning and every constraint check stay local,
 * whichever provider interprets the text, so a proposal is always verified against the model.
 */
export interface LayoutAssistantProvider {
  readonly name: string;
  interpret(text: string, project: Project, ctx?: InterpretContext): Promise<Intent>;
}

/** Default: the deterministic parser in parse.ts. Runs offline and instantly. */
export const localProvider: LayoutAssistantProvider = {
  name: 'local',
  async interpret(text, project, ctx) {
    return parseCommand(text, project, { view: ctx?.view });
  },
};

// A server-backed language model plugs in here by implementing LayoutAssistantProvider:
// send the text with a compact project summary (item labels and names, zone names, flow names,
// building names, site element names and site route names) to your own endpoint, validate the JSON
// it returns against Intent, and fall back to localProvider when the reply is missing or invalid.
// Register it with setProvider().

let current: LayoutAssistantProvider = localProvider;

export const getProvider = () => current;
export function setProvider(p: LayoutAssistantProvider) { current = p; }
