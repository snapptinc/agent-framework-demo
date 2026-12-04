import { fileURLToPath } from 'node:url';

/** Folders at the package root, from `src` (tests) or `dist` (Promptfoo). */
export const packageDir = (name: string) =>
  fileURLToPath(new URL(`../${name}`, import.meta.url));
