/**
 * The `cn` helper every component uses to combine class names.
 *
 * `clsx` joins conditional class names; `tailwind-merge` then resolves
 * conflicts by keeping the *last* utility in each group. That second step is
 * what makes components overridable from outside:
 *
 *   cn('px-4 py-2', 'px-6')  →  'py-2 px-6'
 *
 * Plain string concatenation would emit `px-4 px-6` and leave the winner to CSS
 * source order, which is unpredictable — a caller passing `className="px-6"`
 * would sometimes be ignored.
 */

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
