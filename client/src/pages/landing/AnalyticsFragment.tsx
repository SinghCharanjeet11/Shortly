/**
 * A working fragment of the analytics screen, at real size, as the page's
 * picture of the product.
 *
 * Sample data, labelled as such in the panel. Every total is computed from the
 * rows below it, so the figures add up the way the real screen's do.
 */

import { cx } from '../../components/ui.js';
import { formatNumber } from '../../lib/linkStatus.js';

const DAYS = [38, 52, 47, 61, 90, 142, 188, 121, 97, 84, 76, 102, 95, 91];
const FIRST_DAY = new Date(2026, 2, 2); // 2 March

const COUNTRIES = [
  ['India', 412],
  ['United States', 301],
  ['United Kingdom', 166],
  ['Germany', 118],
  ['Brazil', 97],
  ['Elsewhere', 190],
] as const;

const REFERRERS = [
  ['Direct or app', 508],
  ['Email', 344],
  ['linkedin.com', 221],
  ['news.ycombinator.com', 129],
  ['Elsewhere', 82],
] as const;

const TOTAL = DAYS.reduce((a, b) => a + b, 0);
const UNIQUE = 1019;
const BOTS = 63;

// The breakdowns are cuts of the same clicks; they must sum to the same total.
console.assert(
  COUNTRIES.reduce((a, [, n]) => a + n, 0) === TOTAL &&
    REFERRERS.reduce((a, [, n]) => a + n, 0) === TOTAL,
  'Analytics fragment: breakdowns do not add up to the total',
);

const PEAK = Math.max(...DAYS);
const PEAK_INDEX = DAYS.indexOf(PEAK);

function dayLabel(index: number): string {
  const date = new Date(FIRST_DAY);
  date.setDate(date.getDate() + index);
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function Chart() {
  const width = 640;
  const height = 200;
  const pad = { top: 28, right: 8, bottom: 26, left: 32 };
  const max = 200; // a round tick above the peak
  const x = (i: number) => pad.left + (i * (width - pad.left - pad.right)) / (DAYS.length - 1);
  const y = (v: number) => pad.top + (1 - v / max) * (height - pad.top - pad.bottom);
  const line = DAYS.map(
    (v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`,
  ).join('');
  const area = `${line}L${x(DAYS.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;

  return (
    <svg
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      className="h-auto w-full"
      role="img"
      aria-label={`Clicks per day over two weeks, peaking at ${String(PEAK)} on ${dayLabel(PEAK_INDEX)}`}
    >
      {[0, 100, 200].map((tick) => (
        <g key={tick}>
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={y(tick)}
            y2={y(tick)}
            stroke="var(--color-line)"
            strokeDasharray={tick === 0 ? undefined : '3 4'}
          />
          <text
            x={pad.left - 8}
            y={y(tick) + 4}
            textAnchor="end"
            fontSize="11"
            fill="var(--color-muted)"
          >
            {tick}
          </text>
        </g>
      ))}
      <path d={area} fill="var(--color-accent)" opacity="0.12" />
      <path
        d={line}
        fill="none"
        stroke="var(--color-accent)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      {/* The one finding, stated on the mark itself. */}
      <circle cx={x(PEAK_INDEX)} cy={y(PEAK)} r="4" fill="var(--color-accent)" />
      <text
        x={x(PEAK_INDEX) + 8}
        y={y(PEAK) - 8}
        fontSize="12"
        fontWeight="600"
        fill="var(--color-ink)"
      >
        {PEAK} on launch day
      </text>
      {[0, 6, 13].map((i) => (
        <text
          key={i}
          x={x(i)}
          y={height - 6}
          textAnchor={i === 0 ? 'start' : i === 13 ? 'end' : 'middle'}
          fontSize="11"
          fill="var(--color-muted)"
        >
          {dayLabel(i)}
        </text>
      ))}
    </svg>
  );
}

function Bars({ title, rows }: { title: string; rows: readonly (readonly [string, number])[] }) {
  return (
    <div>
      <h4 className="text-muted mb-2 font-sans text-[13px] font-semibold tracking-normal">
        {title}
      </h4>
      <ul className="space-y-2">
        {rows.map(([label, count], index) => {
          const share = Math.round((count / TOTAL) * 100);
          return (
            <li key={label} className="text-[13px]">
              <div className="flex justify-between gap-3">
                <span className="truncate">{label}</span>
                <span className="text-muted tnum">{formatNumber(count)}</span>
              </div>
              <div className="bg-sunken mt-1 h-1.5 rounded-full" aria-hidden="true">
                <div
                  className={cx(
                    'h-full rounded-full',
                    // The leader in the accent; the rest in a neutral, so one
                    // hue carries the chart rather than a rainbow.
                    index === 0 ? 'bg-accent' : 'bg-line-strong',
                  )}
                  style={{ width: `${String(share)}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function AnalyticsFragment() {
  return (
    <figure
      data-ui
      className="bg-surface border-line overflow-hidden rounded-2xl border text-left"
      aria-label="Example of a link's analytics in Shortly"
    >
      <div className="border-line flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
        <div className="min-w-0">
          {/* This deployment's own host: never someone else's real domain. */}
          <p className="font-display truncate text-lg font-extrabold">
            {window.location.host}/spring-26
          </p>
          <p className="text-muted truncate text-[13px]">→ example.com/spring-sale/new-arrivals</p>
        </div>
        <span className="bg-sunken text-muted rounded-full px-2.5 py-1 text-xs font-semibold">
          Example link · last 14 days
        </span>
      </div>

      <dl className="border-line grid grid-cols-3 border-b">
        {[
          ['Clicks', TOTAL],
          ['Unique visitors', UNIQUE],
          ['Bots set aside', BOTS],
        ].map(([label, value], i) => (
          <div key={label} className={cx('px-5 py-4', i > 0 && 'border-line border-l')}>
            <dt className="text-muted text-[13px]">{label}</dt>
            <dd className="font-display tnum mt-0.5 text-[26px] leading-tight font-extrabold">
              {formatNumber(value as number)}
            </dd>
          </div>
        ))}
      </dl>

      <div className="px-3 pt-4 pb-2 sm:px-5">
        <Chart />
      </div>

      <div className="border-line grid gap-6 border-t px-5 py-5 sm:grid-cols-2">
        <Bars title="Countries" rows={COUNTRIES} />
        <Bars title="Referrers" rows={REFERRERS} />
      </div>
    </figure>
  );
}
