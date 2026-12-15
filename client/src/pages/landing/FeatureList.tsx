/**
 * The capabilities, set as the product's own finder, scaled up until it is the
 * section. Typing filters the rows; hover, focus or the arrow keys select one,
 * and the selected row opens its one sentence on an accent block.
 */

import { useId, useState, type KeyboardEvent } from 'react';
import { cx, Icon } from '../../components/ui.js';

const FEATURES = [
  {
    name: 'Custom aliases',
    body: 'Choose the code yourself: /spring-26 instead of seven random characters.',
  },
  {
    name: 'Expiry dates',
    body: 'Pick a date and time. After it, visitors get a page saying the link has expired.',
  },
  {
    name: 'Click limits',
    body: 'Cap a link at a number of opens. The count is exact, kept in Redis, never estimated.',
  },
  {
    name: 'Passwords',
    body: 'Visitors meet an unlock page first. The password is hashed with Argon2id.',
  },
  {
    name: 'QR codes',
    body: 'A PNG or SVG for every link, sized for a poster or a slide.',
  },
  {
    name: 'UTM campaigns',
    body: 'Tag the destination for your analytics tool without editing the URL by hand.',
  },
  {
    name: 'CSV export',
    body: 'Every click in a date range as a spreadsheet, with bots marked.',
  },
  {
    name: 'API keys',
    body: 'Create and manage links from a script. The OpenAPI docs live at /api/docs.',
  },
] as const;

export function FeatureList() {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>(FEATURES[0].name);

  const q = query.trim().toLowerCase();
  const rows = q
    ? FEATURES.filter((f) => f.name.toLowerCase().includes(q) || f.body.toLowerCase().includes(q))
    : FEATURES;
  // Keep a visible selection when the filter removes the selected row.
  const active = rows.some((r) => r.name === selected) ? selected : rows[0]?.name;

  const move = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const index = rows.findIndex((r) => r.name === active);
    const next = rows[(index + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length];
    if (next) setSelected(next.name);
  };

  return (
    <div data-ui>
      <label htmlFor={`${listId}-q`} className="sr-only">
        Find a feature
      </label>
      <div className="bg-sunken flex items-center gap-4 rounded-2xl px-5 sm:px-7">
        <Icon name="search" className="text-muted h-6 w-6 sm:h-8 sm:w-8" />
        <input
          id={`${listId}-q`}
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
          onKeyDown={move}
          placeholder="Find a feature"
          autoComplete="off"
          aria-controls={listId}
          className="font-display placeholder:text-muted/80 h-[1.9em] w-full bg-transparent text-[clamp(22px,2.6vw,40px)] font-bold tracking-[-0.02em] outline-none focus-visible:outline-none"
        />
      </div>

      <ul id={listId} className="mt-4">
        {rows.map((feature) => {
          const isActive = feature.name === active;
          return (
            <li key={feature.name}>
              <button
                type="button"
                onMouseEnter={() => {
                  setSelected(feature.name);
                }}
                onFocus={() => {
                  setSelected(feature.name);
                }}
                onClick={() => {
                  setSelected(feature.name);
                }}
                aria-expanded={isActive}
                className={cx(
                  'block w-full rounded-2xl px-5 py-2 text-left transition-colors duration-200 sm:px-7',
                  isActive ? 'bg-accent text-on-accent' : 'hover:bg-sunken',
                )}
              >
                <span className="font-display block text-[clamp(30px,4.4vw,72px)] leading-[1.1] font-extrabold tracking-[-0.035em]">
                  {feature.name}
                </span>
                {/*
                  Always in the DOM for screen readers and search engines;
                  only the selected row shows it.
                */}
                <span
                  className={cx(
                    'grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease-out-quart)]',
                    isActive ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
                  )}
                >
                  <span className="overflow-hidden">
                    <span className="block max-w-[52ch] pt-1 pb-3 text-[17px] leading-snug">
                      {feature.body}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {rows.length === 0 && (
          <li className="text-muted px-5 py-6 text-[17px] sm:px-7">
            Nothing called that yet. Try “QR” or “password”.
          </li>
        )}
      </ul>
    </div>
  );
}
