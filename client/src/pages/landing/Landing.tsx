/**
 * The landing page.
 *
 * The first screen does the whole job: what Shortly is, in the headline; the
 * working shortener, so a visitor can try it without scrolling; and the
 * analytics page every link gets, as the picture. Everything below supports
 * that screen.
 *
 * Order of the argument:
 *   1. Short links with honest analytics  (hero: headline, shortener, analytics)
 *   2. Everything a link needs            (the features, as a finder)
 *   3. One click, start to finish         (the redirect path, as a slip)
 *   4. What Shortly will not do           (the privacy proof)
 *   5. Start                              (sign up)
 */

import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../store/AuthContext.js';
import { Logo, ThemeToggle } from '../../components/Brand.js';
import { SkipLink } from '../../components/Layout.js';
import { buttonClasses, cx, Icon, useReveal } from '../../components/ui.js';
import { ShortenLine } from './ShortenLine.js';
import { AnalyticsFragment } from './AnalyticsFragment.js';
import { FeatureList } from './FeatureList.js';
import { ClickSlip } from './ClickSlip.js';

/** Stagger index for an entrance (see useReveal). */
const order = (n: number) => ({ '--reveal-order': n }) as CSSProperties;

/** One pair of outer margins for the whole page. */
const FRAME = 'mx-auto w-full max-w-[1680px] px-[clamp(20px,3vw,48px)]';

const REFUSALS = [
  [
    'Send a 301.',
    'Browsers cache a 301 for good, so the link could never be changed or counted again. Every redirect is a 302.',
  ],
  [
    'Keep an IP address.',
    'Each one is hashed with a secret pepper before anything is written down.',
  ],
  [
    'Fetch a page blindly.',
    'Link previews check every address as they connect, so a link cannot point Shortly at its own network.',
  ],
  [
    'Load anything from anyone else.',
    'No third-party script, font or tracker. The content policy on this page forbids it.',
  ],
] as const;

function TopBar() {
  const { user } = useAuth();

  return (
    <div className={cx(FRAME, 'flex h-16 items-center justify-between gap-4 sm:h-20')}>
      <Logo />
      <nav aria-label="On this page" className="hidden items-center gap-8 text-[15px] md:flex">
        <a href="#features" className="text-muted hover:text-ink font-semibold transition-colors">
          Features
        </a>
        <a href="#how" className="text-muted hover:text-ink font-semibold transition-colors">
          How it works
        </a>
        <a href="/api/docs" className="text-muted hover:text-ink font-semibold transition-colors">
          API docs
        </a>
      </nav>
      <nav aria-label="Account" className="flex items-center gap-2 whitespace-nowrap sm:gap-3">
        <ThemeToggle />
        {user ? (
          <Link to="/dashboard" className={buttonClasses('primary', 'sm')}>
            Your links
          </Link>
        ) : (
          <>
            <Link
              to="/login"
              className="hover:bg-sunken rounded-full px-3 py-1.5 text-[15px] font-semibold transition-colors"
            >
              Log in
            </Link>
            <Link to="/register" className={buttonClasses('primary', 'sm')}>
              Sign up
            </Link>
          </>
        )}
      </nav>
    </div>
  );
}

function Hero() {
  return (
    <header>
      <TopBar />
      {/*
        Two columns from lg: the headline and the live shortener on the left,
        the analytics page every link gets on the right. Below lg they stack,
        shortener first, so a phone can use it without scrolling.
      */}
      <div
        className={cx(
          FRAME,
          'grid items-center gap-12 pt-10 pb-24 sm:pt-16 sm:pb-32 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14 xl:gap-20',
        )}
      >
        <div>
          <h1
            data-reveal
            className="max-w-[13ch] text-[clamp(40px,7.2vw,64px)] lg:text-[clamp(52px,5.2vw,80px)] leading-[1.02] font-extrabold tracking-[-0.035em]"
          >
            Short links with honest analytics.
          </h1>
          <p
            data-reveal
            style={order(1)}
            className="text-muted mt-5 max-w-[46ch] text-[18px] leading-relaxed lg:text-[20px]"
          >
            Paste a long URL, get seven characters back, and see who opens it. Real visitors are
            counted, bots are set aside, and no IP address is ever stored.
          </p>
          <div data-reveal style={order(2)} id="shorten" className="mt-9 scroll-mt-24">
            <ShortenLine />
          </div>
        </div>

        <figure data-reveal style={order(3)} className="min-w-0">
          <AnalyticsFragment />
          <figcaption className="text-muted mt-4 text-[15px] leading-relaxed">
            Every link gets a page like this: clicks over time, unique visitors, countries and
            referrers. Bots are counted separately, so the number you quote is people.
          </figcaption>
        </figure>
      </div>
    </header>
  );
}

function Footer() {
  const { user } = useAuth();
  const columns = [
    {
      title: 'Shortly',
      links: [
        ['#shorten', 'Shorten a link'],
        ['#features', 'Features'],
        ['#how', 'How a click works'],
      ],
    },
    {
      title: 'Account',
      links: user
        ? [
            ['/dashboard', 'Your links'],
            ['/settings', 'Settings'],
          ]
        : [
            ['/login', 'Log in'],
            ['/register', 'Create account'],
          ],
    },
    {
      title: 'Developers',
      links: [
        ['/api/docs', 'API docs'],
        ['/api/docs.json', 'OpenAPI spec'],
      ],
    },
  ] as const;

  return (
    <footer className="bg-ink text-canvas">
      <div className={cx(FRAME, 'pt-16 pb-8')}>
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 text-[15px] md:grid-cols-4">
          {columns.map((column) => (
            <div key={column.title}>
              <h2 className="font-sans text-[15px] font-bold tracking-normal">{column.title}</h2>
              <ul className="mt-3 space-y-1.5">
                {column.links.map(([href, label]) => (
                  <li key={href}>
                    {href.startsWith('/') && !href.startsWith('/api') ? (
                      <Link to={href} className="opacity-70 hover:opacity-100">
                        {label}
                      </Link>
                    ) : (
                      <a href={href} className="opacity-70 hover:opacity-100">
                        {label}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div>
            <h2 className="font-sans text-[15px] font-bold tracking-normal">Privacy</h2>
            <p className="mt-3 max-w-[30ch] opacity-70">
              IP addresses are hashed, never stored. Fonts and scripts come from this server only.
            </p>
          </div>
        </div>

        <div className="mt-20 flex flex-wrap items-end justify-between gap-4">
          <p
            aria-hidden="true"
            className="font-display text-[clamp(40px,7vw,96px)] leading-[0.9] font-black tracking-[-0.045em] select-none"
          >
            Shortly
          </p>
          <p className="text-[13px] opacity-60">Open source under the MIT licence.</p>
        </div>
      </div>
    </footer>
  );
}

export function Landing() {
  const { user } = useAuth();
  const revealRef = useReveal<HTMLDivElement>();

  return (
    <div ref={revealRef} className="overflow-x-clip">
      <SkipLink />
      <Hero />

      <main id="main">
        {/* 2 — the features, as the product's finder */}
        <section
          id="features"
          aria-labelledby="features-heading"
          className={cx(FRAME, 'scroll-mt-6 pt-8 pb-28 sm:pb-40')}
        >
          <h2
            id="features-heading"
            data-reveal
            className="mb-8 max-w-[22ch] text-[clamp(30px,3.2vw,48px)] leading-[1.05] font-extrabold"
          >
            Everything a link needs, nothing it does not.
          </h2>
          <div data-reveal style={order(1)}>
            <FeatureList />
          </div>
        </section>

        {/* 3 — the redirect path, as a slip on a colour field */}
        <section
          id="how"
          aria-labelledby="how-heading"
          className="bg-accent text-on-accent scroll-mt-0"
        >
          <div
            className={cx(FRAME, 'grid items-start gap-12 py-24 sm:py-32 lg:grid-cols-12 lg:gap-8')}
          >
            <div className="lg:col-span-5">
              <h2
                id="how-heading"
                data-reveal
                className="text-[clamp(30px,3.2vw,48px)] leading-[1.05] font-extrabold"
              >
                One click, start to finish.
              </h2>
              <p
                data-reveal
                style={order(1)}
                className="mt-5 max-w-[34ch] text-[17px] leading-relaxed lg:text-[20px]"
              >
                A short link is opened far more often than it is made, so Shortly is built around
                the open. The visitor waits for one Redis lookup and nothing else. Analytics happen
                after they have gone, in a separate worker.
              </p>
            </div>
            <div data-reveal style={order(2)} className="lg:col-span-5 lg:col-start-7">
              <ClickSlip />
            </div>
          </div>
        </section>

        {/* 4 — the privacy proof */}
        <section
          aria-labelledby="refusals-heading"
          className={cx(FRAME, 'grid gap-10 py-28 sm:py-40 lg:grid-cols-12 lg:gap-8')}
        >
          <h2
            id="refusals-heading"
            data-reveal
            className="text-[clamp(30px,3.2vw,48px)] leading-[1.05] font-extrabold lg:col-span-4"
          >
            What Shortly will not do.
          </h2>
          <ul className="space-y-10 lg:col-span-7 lg:col-start-6">
            {REFUSALS.map(([claim, reason], index) => (
              <li key={claim} data-reveal style={order(index)}>
                <p className="font-display text-[clamp(26px,2.2vw,32px)] leading-tight font-extrabold tracking-[-0.025em]">
                  {claim}
                </p>
                <p className="text-muted mt-2 max-w-[52ch] text-[17px] leading-relaxed">{reason}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* 5 — the whole band is the action */}
        <section aria-labelledby="start-heading">
          <Link
            to={user ? '/dashboard' : '/register'}
            className="group bg-accent text-on-accent hover:bg-ink hover:text-canvas focus-visible:bg-ink focus-visible:text-canvas block transition-colors duration-150 focus-visible:outline-none"
          >
            <div
              className={cx(
                FRAME,
                'flex flex-col gap-8 py-20 sm:flex-row sm:items-end sm:justify-between sm:py-28',
              )}
            >
              <div>
                <h2
                  id="start-heading"
                  className="text-[clamp(40px,6vw,88px)] leading-[1] font-extrabold tracking-[-0.035em]"
                >
                  {user ? 'Back to your links.' : 'Start shortening.'}
                </h2>
                <p className="mt-4 max-w-[40ch] text-[17px] leading-snug lg:text-[20px]">
                  {user
                    ? 'Their clicks, their settings and their QR codes.'
                    : 'A free account keeps your links, lets you change them later and shows who opens them.'}
                </p>
              </div>
              <span className="border-on-accent/40 group-hover:border-canvas/40 inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-2 sm:h-24 sm:w-24">
                <Icon
                  name="arrowUpRight"
                  className="h-7 w-7 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 sm:h-10 sm:w-10"
                />
              </span>
            </div>
          </Link>
        </section>
      </main>

      <Footer />
    </div>
  );
}
