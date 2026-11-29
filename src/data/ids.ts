import { nanoid } from 'nanoid';

/**
 * A project id for a fresh copy of built-in content (the sample, a preset). Every copy gets its own, so the browser keeps
 * work on one copy apart from the next copy started from the same content.
 */
export const freshId = (base: string) => `${base}-${nanoid(8)}`;
