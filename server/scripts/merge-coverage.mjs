// Merges the unit and integration coverage reports into one, and gates on it.
//
// Each suite on its own tells a misleading story. The unit report shows
// controllers and repositories at ~0% because they are tested against a real
// database instead; the integration report misses the branches only unit tests
// reach. The union is the honest number — this was item 5 under "Known
// limitations" in docs/DESIGN.md.
//
// Usage (from server/): run both suites with coverage, then this.
//   npm run test:coverage:merged

import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import console from 'node:console';
import process from 'node:process';
import libCoverage from 'istanbul-lib-coverage';
import libReport from 'istanbul-lib-report';
import reports from 'istanbul-reports';

const serverRoot = join(import.meta.dirname, '..');
const inputs = ['unit', 'integration'].map((suite) =>
  join(serverRoot, 'coverage', suite, 'coverage-final.json'),
);
const outputDir = join(serverRoot, 'coverage', 'merged');

/**
 * Thresholds for the merged report, each set just under its measurement for
 * the same reason as the unit gate: a threshold with slack in it stops being a
 * gate. `services` is the plan's own bar (≥ 80% on the business-logic layer).
 */
// Measured: global 86.76 / 83.8 / 85.48 / 75.8, services 92.91 / 88.56 / 90.19
// / 84.35 (lines / statements / functions / branches).
const THRESHOLDS = {
  global: { lines: 86, statements: 83, functions: 85, branches: 75 },
  services: { lines: 92, statements: 88, functions: 90, branches: 84 },
};

const missing = inputs.filter((path) => !existsSync(path));
if (missing.length > 0) {
  console.error(`Missing coverage input(s):\n  ${missing.join('\n  ')}`);
  console.error('Run the unit and integration suites with --coverage first.');
  process.exit(1);
}

const map = libCoverage.createCoverageMap({});
for (const path of inputs) map.merge(JSON.parse(readFileSync(path, 'utf8')));

const context = libReport.createContext({ dir: outputDir, coverageMap: map });
for (const name of ['html', 'lcovonly', 'json-summary', 'text-summary']) {
  reports.create(name).execute(context);
}

/** Aggregates the files matching `predicate` into one summary. */
function summarise(predicate) {
  const summary = libCoverage.createCoverageSummary();
  for (const file of map.files()) {
    if (predicate(relative(serverRoot, file).split(sep).join('/'))) {
      summary.merge(map.fileCoverageFor(file).toSummary());
    }
  }
  return summary;
}

const scopes = {
  global: summarise(() => true),
  services: summarise((file) => /^src\/modules\/.+\.service\.ts$/.test(file)),
};

let failed = false;
for (const [scope, summary] of Object.entries(scopes)) {
  for (const [metric, minimum] of Object.entries(THRESHOLDS[scope])) {
    const actual = summary[metric].pct;
    const ok = actual >= minimum;
    if (!ok) failed = true;
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} ${scope.padEnd(8)} ${metric.padEnd(10)} ${String(actual).padStart(6)}%  (min ${String(minimum)}%)`,
    );
  }
}

console.log(`\nMerged report: ${relative(process.cwd(), join(outputDir, 'index.html'))}`);
if (failed) process.exit(1);
