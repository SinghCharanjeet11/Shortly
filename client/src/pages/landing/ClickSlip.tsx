/**
 * What happens when someone opens a short link, printed as a slip.
 *
 * Every row is true of the code: the redirect resolves from Redis, answers
 * 302, and pushes the click onto a BullMQ queue that a separate worker drains
 * (see docs/DESIGN.md).
 */

const STAGES = [
  {
    when: 'While the visitor waits',
    rows: [
      ['Find the code', 'Redis'],
      ['Check expiry, limit, password', 'cached'],
      ['Send them on', '302 Found'],
    ],
  },
  {
    when: 'After they have gone',
    rows: [
      ['Queue the click', 'BullMQ'],
      ['Hash the IP with a secret pepper', 'SHA-256'],
      ['Read country, referrer, device', 'worker'],
      ['Set bots aside', 'excluded'],
    ],
  },
] as const;

export function ClickSlip() {
  return (
    <div
      data-ui
      className="bg-canvas text-ink mx-auto w-full max-w-[460px] px-6 pt-7 pb-10 sm:px-8"
      style={{
        // The torn bottom edge: a zigzag of 14px teeth.
        clipPath:
          'polygon(0 0, 100% 0, 100% calc(100% - 12px), ' +
          Array.from({ length: 33 }, (_, i) => {
            const x = 100 - (i * 100) / 32;
            return `${x.toFixed(3)}% ${i % 2 === 0 ? 'calc(100% - 12px)' : '100%'}`;
          }).join(', ') +
          ')',
      }}
    >
      <p className="flex justify-between text-[13px] font-semibold">
        <span>One open of /spring-26</span>
        <span className="text-muted">12:04:31</span>
      </p>

      {STAGES.map((stage) => (
        <div key={stage.when} className="mt-7">
          <p className="text-[16px] font-bold">{stage.when}</p>
          <ul className="mt-2 space-y-2">
            {stage.rows.map(([what, how]) => (
              <li key={what} className="flex items-baseline gap-2 text-[15px]">
                <span>{what}</span>
                {/* Dot leader, like a receipt. */}
                <span
                  aria-hidden="true"
                  className="min-w-6 flex-1 translate-y-[-3px] self-end border-b-[3px] border-dotted border-current opacity-25"
                />
                <span className="tnum font-semibold">{how}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}

      <p className="bg-ink text-canvas -mx-6 mt-8 flex h-11 items-center justify-between px-6 text-[15px] font-semibold sm:-mx-8 sm:px-8">
        <span>On your dashboard</span>
        <span>seconds later</span>
      </p>
    </div>
  );
}
