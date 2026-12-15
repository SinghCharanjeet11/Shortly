/**
 * Clicks over time: a single-series line chart in plain SVG.
 *
 * Replaces Recharts, which was the largest dependency in the bundle for what
 * is one line and an axis. One hue (the accent) on the data, a flat 12% tint
 * under it, three or four faint gridlines at round ticks, no legend for a
 * single series, and a readout of the bucket under the pointer.
 *
 * Expects a zero-filled series (see lib/series.ts).
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { SeriesPoint } from '../lib/series.js';
import { formatNumber } from '../lib/linkStatus.js';

/** A round maximum just above the data: 7 → 8, 43 → 50, 188 → 200. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    if (step * magnitude >= value) return step * magnitude;
  }
  return 10 * magnitude;
}

export function LineChart({
  points,
  bucket,
  height = 240,
  label,
}: {
  points: readonly SeriesPoint[];
  bucket: 'hour' | 'day';
  height?: number;
  /** The accessible summary of what the chart shows. */
  label: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  // Unknown until measured. Starting from a guess (it was 640) let the SVG's
  // own width size an auto grid track on a phone, and the observer then
  // measured that inflated track: the card stayed 640px wide on a 390px screen.
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(240, Math.round(entry.contentRect.width)));
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);

  const pad = { top: 16, right: 12, bottom: 28, left: 36 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const max = useMemo(() => niceMax(Math.max(0, ...points.map((p) => p.clicks))), [points]);
  const ticks = [0, max / 2, max].filter((t) => Number.isInteger(t));

  const x = (i: number) =>
    pad.left + (points.length <= 1 ? innerW / 2 : (i * innerW) / (points.length - 1));
  const y = (v: number) => pad.top + (1 - v / max) * innerH;

  const line = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.clicks).toFixed(1)}`)
    .join('');
  const area =
    points.length > 0
      ? `${line}L${x(points.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`
      : '';

  const format = (iso: string, long = false) => {
    const date = new Date(iso);
    if (bucket === 'hour') {
      return long
        ? date.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
        : date.toLocaleTimeString([], { hour: '2-digit' });
    }
    return date.toLocaleDateString([], {
      day: 'numeric',
      month: 'short',
      ...(long && { weekday: 'short' }),
    });
  };

  // Three or four x labels, evenly spaced, always including both ends.
  const labelEvery = Math.max(1, Math.ceil((points.length - 1) / (width < 480 ? 2 : 4)));
  const xLabels = points
    .map((_, i) => i)
    .filter(
      (i) =>
        i === 0 ||
        i === points.length - 1 ||
        (i % labelEvery === 0 && points.length - 1 - i > labelEvery / 2),
    );

  const handleMove = (event: PointerEvent<SVGSVGElement>) => {
    if (points.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left - pad.left;
    const index = Math.round((px / innerW) * (points.length - 1));
    setHover(Math.min(points.length - 1, Math.max(0, index)));
  };

  const hovered = hover === null ? undefined : points[hover];

  return (
    <div ref={wrapRef} className="relative w-full min-w-0 overflow-hidden" style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={label}
          className="block touch-pan-y"
          onPointerMove={handleMove}
          onPointerDown={handleMove}
          onPointerLeave={() => {
            setHover(null);
          }}
        >
          {ticks.map((tick) => (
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
                x={pad.left - 10}
                y={y(tick) + 4}
                textAnchor="end"
                fontSize="11"
                fill="var(--color-muted)"
                className="tnum"
              >
                {formatNumber(tick)}
              </text>
            </g>
          ))}

          {area && <path d={area} fill="var(--color-accent)" opacity="0.12" />}
          {points.length > 1 && (
            <path
              d={line}
              fill="none"
              stroke="var(--color-accent)"
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
          {points.length === 1 && points[0] && (
            <circle cx={x(0)} cy={y(points[0].clicks)} r="4" fill="var(--color-accent)" />
          )}

          {xLabels.map((i) => (
            <text
              key={i}
              x={x(i)}
              y={height - 8}
              textAnchor={i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}
              fontSize="11"
              fill="var(--color-muted)"
            >
              {points[i] ? format(points[i].timestamp) : ''}
            </text>
          ))}

          {hovered && hover !== null && (
            <g pointerEvents="none">
              <line
                x1={x(hover)}
                x2={x(hover)}
                y1={pad.top}
                y2={pad.top + innerH}
                stroke="var(--color-line-strong)"
              />
              <circle
                cx={x(hover)}
                cy={y(hovered.clicks)}
                r="4.5"
                fill="var(--color-surface)"
                stroke="var(--color-accent)"
                strokeWidth="2"
              />
            </g>
          )}
        </svg>
      )}

      {hovered && hover !== null && (
        <div
          className="bg-ink text-canvas pointer-events-none absolute top-0 rounded-lg px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
          style={{
            left: Math.min(Math.max(x(hover), 70), width - 70),
            transform: 'translateX(-50%)',
          }}
        >
          <span className="font-semibold">
            {formatNumber(hovered.clicks)} {hovered.clicks === 1 ? 'click' : 'clicks'}
          </span>{' '}
          <span className="opacity-70">{format(hovered.timestamp, true)}</span>
        </div>
      )}
    </div>
  );
}
