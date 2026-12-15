/**
 * Copy-to-clipboard button with confirmation feedback.
 */

import { useEffect, useState } from 'react';
import { Button, Icon } from './ui.js';

export function CopyButton({
  value,
  label = 'Copy',
  variant = 'secondary',
  size = 'md',
  className,
}: {
  value: string;
  label?: string;
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  // Reset the confirmation after a moment. The cleanup stops rapid clicks
  // stacking timers, and a timer firing on an unmounted component.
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
        // failing silently, offer the text so it can be copied by hand.
        window.prompt('Copy this link:', value);
      });
  };

  return (
    <Button
      variant={variant}
      size={size}
      onClick={handleCopy}
      className={className}
      // The visible label changes; this keeps screen readers in step.
      aria-label={copied ? 'Copied to clipboard' : `${label} ${value}`}
    >
      <Icon name={copied ? 'check' : 'copy'} />
      {copied ? 'Copied' : label}
    </Button>
  );
}
