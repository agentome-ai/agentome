import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useState } from 'react';
import { t, tn } from '../i18n';
import { Button } from '../ui/button';
import * as D from '../ui/dialog';

// A terminal in the person's own place on the server, to sign in to Claude Code (`claude`) and
// Codex (`codex login --device-auth`: the browser cannot reach the place for its usual callback). The keystrokes go to the shell as binary frames and a size as a text
// frame; nothing of it is kept by Agentome.

/** The terminal's colours from the page's own tokens, so it follows the light and dark themes. */
function themeOf(element: HTMLElement) {
  const style = getComputedStyle(element);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    background: token('--bg-sunken', '#fafafa'),
    foreground: token('--ink', '#111113'),
    cursor: token('--ink', '#111113'),
    selectionBackground: token('--bg-selected', '#ececee'),
  };
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/**
 * A one-line paste without the bracketed-paste marks. Claude Code's sign-in prompt does not take
 * a bracketed paste (anthropics/claude-code#47745), so the code from the browser never arrived;
 * a single line is as safe in a shell without the marks, and a longer paste keeps them.
 */
export function unbracketed(data: string): string {
  if (!data.startsWith(PASTE_START) || !data.endsWith(PASTE_END)) return data;
  const text = data.slice(PASTE_START.length, -PASTE_END.length);
  return /[\r\n]/.test(text) ? data : text;
}

/**
 * Whether a key is the browser's to copy or paste with, not the shell's: Ctrl+V (and Ctrl+Shift+V)
 * pastes, and Ctrl+C copies while text is selected. xterm.js sends them to the shell as ^V and ^C
 * otherwise, so a person on Windows, a Mac keyboard on a Windows desktop among them, could not
 * paste the sign-in code. Cmd on a Mac is the browser's already.
 */
export function clipboardKey(
  event: Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'altKey' | 'metaKey'>,
  selected: boolean,
): boolean {
  if (event.type !== 'keydown' || !event.ctrlKey || event.altKey || event.metaKey) return false;
  const key = event.key.toLowerCase();
  return key === 'v' || (key === 'c' && selected);
}

export function terminalUrl(location: Pick<Location, 'protocol' | 'host'>) {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/me/place/terminal`;
}

export function PlaceTerminal(props: { open: boolean; onClose: () => void }) {
  // A ref the dialog sets once its content is in the page: the portal mounts after this renders.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');
  // Why the server closed it, when it says: idle too long, signed out.
  const [why, setWhy] = useState('');

  useEffect(() => {
    if (!props.open || !host) return;
    const element = host;
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: getComputedStyle(element).getPropertyValue('--font-mono').trim() || 'monospace',
      fontSize: 13,
      theme: themeOf(element),
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    // False lets the browser have the key: its paste event reaches xterm.js as a paste.
    terminal.attachCustomKeyEventHandler((event) => !clipboardKey(event, terminal.hasSelection()));
    terminal.open(element);
    fit.fit();
    setStatus('connecting');
    setWhy('');
    const socket = new WebSocket(terminalUrl(window.location));
    socket.binaryType = 'arraybuffer';
    const encoder = new TextEncoder();
    const sendSize = () => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ cols: terminal.cols, rows: terminal.rows }));
      }
    };
    socket.onopen = () => {
      setStatus('open');
      sendSize();
      terminal.focus();
    };
    socket.onmessage = (event: MessageEvent<ArrayBuffer>) =>
      terminal.write(new Uint8Array(event.data));
    socket.onclose = (event) => {
      setWhy(event.reason);
      setStatus('closed');
    };
    const typed = terminal.onData((data) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(encoder.encode(unbracketed(data)));
    });
    const resized = new ResizeObserver(() => {
      fit.fit();
      sendSize();
    });
    resized.observe(element);
    return () => {
      resized.disconnect();
      typed.dispose();
      socket.close();
      terminal.dispose();
    };
  }, [props.open, host]);

  return (
    <D.Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <D.DialogContent size="wide">
        <D.DialogTitle>{t('admin.seats.terminal')}</D.DialogTitle>
        <D.DialogDescription>
          {tn('admin.seats.terminalText', {
            claude: <code>claude</code>,
            codex: <code>codex login --device-auth</code>,
          })}
        </D.DialogDescription>
        <div
          ref={setHost}
          className="h-[420px] w-full overflow-hidden rounded-md border border-line bg-desk p-2"
          aria-label={t('admin.seats.terminalLabel')}
        />
        {/* Escape belongs to the terminal: a button closes the window. */}
        <div className="flex items-center gap-4">
          <p className="min-w-0 flex-1 text-ink-2" aria-live="polite">
            {status === 'connecting'
              ? t('admin.seats.waking')
              : status === 'closed'
                ? `${why ? `${why}. ` : ''}${t('admin.seats.closed')}`
                : t('admin.seats.connected')}
          </p>
          <D.DialogClose asChild>
            <Button>{t('admin.seats.closeTerminal')}</Button>
          </D.DialogClose>
        </div>
      </D.DialogContent>
    </D.Dialog>
  );
}
