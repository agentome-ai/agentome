import { Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

/**
 * What a word or a number means, behind a small "i" beside it: for the few words a newcomer
 * cannot guess (Accepted, at API prices). A popover, not a tooltip: it opens on a click or a
 * tap, and a screen reader reaches it as a button.
 */
export function Hint(props: { topic: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`About ${props.topic}`}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm align-middle text-ink-3 hover:text-ink"
      >
        <Info aria-hidden="true" className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent className="max-w-72 p-3 text-small font-normal text-ink-2">
        {props.children}
      </PopoverContent>
    </Popover>
  );
}
