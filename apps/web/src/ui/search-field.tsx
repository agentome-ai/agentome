import { Search, X } from 'lucide-react';
import * as React from 'react';
import { cn } from './cn';
import { highlightParts } from './search';

/**
 * The search box of a list: a field with the glass, and a button that clears it. Escape clears
 * it too, then lets go of it. `/` from anywhere on the page puts the cursor in it, unless the
 * person is typing elsewhere.
 */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  className,
  slash = true,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The field's name for a screen reader, as "Search tasks". */
  label: string;
  placeholder?: string;
  className?: string;
  /** Whether `/` focuses this field: one field a page. */
  slash?: boolean;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!slash) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
          target.closest('[role=dialog], [role=menu], [role=listbox]'))
      ) {
        return;
      }
      event.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [slash]);
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3"
      />
      <input
        ref={ref}
        type="search"
        role="searchbox"
        aria-label={label}
        value={value}
        placeholder={placeholder ?? label}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          if (value) {
            event.stopPropagation();
            onChange('');
          } else {
            event.currentTarget.blur();
          }
        }}
        className="h-8 w-full min-w-0 rounded-md border border-line-control bg-raised pr-8 pl-8 text-ink placeholder:text-ink-3 focus-visible:border-ink focus-visible:outline-1 focus-visible:outline-offset-0 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onChange('');
            ref.current?.focus();
          }}
          className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

/** A text with the query's words marked, for a list being searched. */
export function Highlight({ text, query }: { text: string; query: string }) {
  const parts = highlightParts(text, query);
  if (parts.length === 1 && !parts[0]?.hit) return <>{text}</>;
  return (
    <>
      {parts.map((part, index) =>
        part.hit ? (
          <mark key={index} className="rounded-xs bg-accent-subtle text-inherit">
            {part.text}
          </mark>
        ) : (
          <React.Fragment key={index}>{part.text}</React.Fragment>
        ),
      )}
    </>
  );
}

/**
 * The line under a filtered list: how many of how many it shows, and a button to show all again.
 * Nothing when no filter is on.
 */
export function FilterSummary({
  shown,
  total,
  noun,
  active,
  onClear,
}: {
  shown: number;
  total: number;
  /** The plural of what is counted, as "tasks". */
  noun: string;
  active: boolean;
  onClear: () => void;
}) {
  if (!active) return null;
  return (
    <p className="flex items-center gap-2 text-small text-ink-3" aria-live="polite">
      {shown} of {total} {noun}
      <button type="button" onClick={onClear} className="text-ink-2 underline hover:text-ink">
        Clear filters
      </button>
    </p>
  );
}
