// Builds packages/shared after `npm install` / `npm ci`.
//
// The shared contract publishes its types from `dist/`, which is gitignored
// build output. Without this, a fresh clone resolves `@shortly/shared` to
// nothing: ESLint reports ~136 phantom `no-unsafe-*` errors against correct
// code, and Vitest cannot import the package at all, until something happens
// to build it. That was the first item under "What I would do differently" in
// docs/DESIGN.md.
//
// It skips — successfully — in the two situations where building is
// impossible or pointless, rather than failing the install:
//
//   • Docker's dependency layer copies only the package.json files before
//     `npm ci`, so the sources and tsconfigs are not there yet. The Dockerfiles
//     build explicitly once they are.
//   • A production install (`--omit=dev`) has no TypeScript, and nothing at
//     runtime needs the sources compiled again.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import console from 'node:console';
import process from 'node:process';

const root = join(import.meta.dirname, '..');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');

const required = [
  join(root, 'tsconfig.base.json'),
  join(root, 'packages', 'shared', 'tsconfig.json'),
  tsc,
];

const missing = required.find((path) => !existsSync(path));
if (missing) {
  console.log(`[postinstall] skipping @shortly/shared build: ${missing} not present`);
  process.exit(0);
}

execFileSync(process.execPath, [tsc, '-b', join(root, 'packages', 'shared')], {
  stdio: 'inherit',
});
