/**
 * Output-path helpers for replay edits.
 *
 * A replay source may be named `.zip` or `.flashback` (both are supported by the
 * finder and parser), so deriving a default output name must strip either
 * suffix — replacing only `\.zip$` turned a `.flashback` source into its own
 * output path and silently overwrote the original. We also refuse any explicit
 * output that resolves to the source itself.
 */

import { resolve } from 'node:path';

/** Derive a sibling output path, replacing a .zip/.flashback suffix if present. */
export function outputPathFor(source, suffix) {
  const stripped = source.replace(/\.(?:zip|flashback)$/i, '');
  return `${stripped}${suffix}`;
}

/** Throw if `output` points at the source replay (case-insensitive on Windows). */
export function assertNotSource(source, output) {
  const normalize = (value) => {
    const absolute = resolve(value);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  };
  if (normalize(source) === normalize(output)) {
    throw new Error(
      `refusing to overwrite the source replay (${resolve(output)}); choose a different output path`,
    );
  }
}
