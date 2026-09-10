/**
 * Copy-to-clipboard button with confirmation feedback.
 */

import { useEffect, useState } from 'react';
import { Button } from './ui.js';

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  // Reset the confirmation after a moment. The cleanup matters: without it, a
  // component unmounted before the timeout fires would set state on a dead
  // component, and rapid clicks would stack overlapping timers.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const handleCopy = () => {
    navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(true);
      })
      .catch(() => {
        // The Clipboard API needs a secure context and permission. Rather than
        // failing silently, fall back to selecting the text so the user can copy
        // it manually.
        window.prompt('Copy this link:', value);
      });
  };

  return (
    <Button
      variant="secondary"
      onClick={handleCopy}
      // The label changes visually; this keeps screen readers in step.
      aria-label={copied ? 'Copied to clipboard' : `${label} ${value}`}
    >
      {copied ? '✓ Copied' : label}
    </Button>
  );
}
