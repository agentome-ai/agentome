import { cn } from './cn';

/**
 * Beside a feature still in beta (Team chat): a small light-blue pill, in the sign-off blue's
 * subtle ground and text, which reads at AA on both themes. The word is the mark: a name that
 * includes it reads "Team chat Beta" to a screen reader too (WCAG 2.5.3).
 */
export function BetaBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-4.5 shrink-0 items-center rounded-full border border-accent/25 bg-accent-subtle px-1.5 text-[11px] leading-none font-medium text-accent-text',
        className,
      )}
    >
      Beta
    </span>
  );
}
