import { newQuickJSWASMModuleFromVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core';
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';
import { runIn } from './sandbox';
import type { SandboxResult } from './protocol';

// The script sandbox's thread: loads the engine once, then runs each program it is sent, one at a time.

export interface ScriptJob { id: number; code: string; snapshot: string }
export type ScriptReply = SandboxResult & { id: number };

const port = self as unknown as { onmessage: ((e: MessageEvent<ScriptJob>) => void) | null; postMessage: (m: ScriptReply) => void };
let engine: Promise<QuickJSWASMModule> | null = null;

port.onmessage = async ({ data }) => {
  const start = Date.now();
  try {
    engine ??= newQuickJSWASMModuleFromVariant(RELEASE_SYNC);
    port.postMessage({ id: data.id, ...runIn(await engine, data.code, data.snapshot) });
  } catch (e) {
    engine = null;
    port.postMessage({ id: data.id, ok: false, kind: 'engine', message: e instanceof Error ? e.message : String(e), logs: [], ms: Date.now() - start });
  }
};
