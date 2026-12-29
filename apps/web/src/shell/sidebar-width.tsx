import * as React from 'react';
import { t } from '../i18n';
import { storage } from '../theme';
import { cn } from '../ui/cn';

const storageKey = 'agentome-sidebar-width';
const min = 200;
const max = 400;
const keyStep = 16;

const clamp = (width: number) => Math.min(max, Math.max(min, Math.round(width)));

/** The width until the person picks one: wider on a wider window, at the 2xl and 3xl breakpoints. */
const usualWidth = () => (window.innerWidth >= 1680 ? 248 : window.innerWidth >= 1440 ? 232 : 220);
const subscribeWindow = (onChange: () => void) => {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
};

function keptWidth(): number | null {
  const kept = Number.parseInt(storage()?.getItem(storageKey) ?? '', 10);
  return Number.isNaN(kept) ? null : clamp(kept);
}

/** The sidebar's width in px: the one picked in this browser, or the usual one for the window. */
export function useSidebarWidth() {
  const usual = React.useSyncExternalStore(subscribeWindow, usualWidth);
  const [picked, setPicked] = React.useState(keptWidth);
  const [dragging, setDragging] = React.useState(false);
  return { width: picked ?? usual, picked, setPicked, dragging, setDragging };
}

function keep(width: number | null) {
  if (width === null) storage()?.removeItem(storageKey);
  else storage()?.setItem(storageKey, String(width));
}

/** The sidebar's right edge: drag it, or move it with the arrow keys; a double click resets it. */
export function SidebarEdge({
  controls,
  sidebar: { width, picked, setPicked, dragging, setDragging },
}: {
  controls: string;
  sidebar: ReturnType<typeof useSidebarWidth>;
}) {
  const start = React.useRef({ x: 0, width: 0 });
  // Collapsed in the middle of a drag, the edge is gone before the pointer lets go.
  React.useEffect(() => () => setDragging(false), [setDragging]);
  const pick = (next: number | null) => {
    setPicked(next);
    keep(next);
  };
  const drop = () => {
    if (!dragging) return;
    setDragging(false);
    // Kept once, on letting go; a click that moved nothing leaves the usual width usual.
    keep(picked);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('shell.resizeSidebar')}
      aria-controls={controls}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!dragging || event.clientX === start.current.x) return;
        setPicked(clamp(start.current.width + event.clientX - start.current.x));
      }}
      onPointerUp={drop}
      onPointerCancel={drop}
      onDoubleClick={() => pick(null)}
      onKeyDown={(event) => {
        const next = {
          ArrowLeft: width - keyStep,
          ArrowRight: width + keyStep,
          Home: min,
          End: max,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        pick(clamp(next));
      }}
      // A hairline to look at, eight pixels to grab. In focus the line itself takes the focus
      // colour: an outline around it reads as two lines.
      className={cn(
        'absolute inset-y-0 -left-1 w-2 cursor-col-resize touch-none select-none after:absolute after:inset-y-0 after:left-[2.5px] after:w-0.5 hover:after:bg-line-strong focus-visible:outline-none focus-visible:after:bg-[var(--focus)]',
        dragging && 'after:bg-line-strong',
      )}
    />
  );
}
