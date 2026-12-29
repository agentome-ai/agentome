import { CalendarClock, Ellipsis, KeyRound, Plus, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, asApiError, formatDate, timeAgo } from '../api';
import { type Key, t } from '../i18n';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { fieldChip } from '../ui/chip';
import { cn } from '../ui/cn';
import { Copyable } from '../ui/copyable';
import * as D from '../ui/dialog';
import * as M from '../ui/dropdown-menu';
import { Select, SelectChip, SelectContent, SelectItem } from '../ui/select';
import { Table, TableCell, TableHead, TableRow } from '../ui/table';
import { leadTile } from '../ui/tint';

// A person's tokens for the management MCP and the API: named, shown once when made,
// revoked here. The command for Claude Code stands next to a new token, so the one time the token
// is in view is the time it is needed. A token is made for a time, up to a year, and may be made
// to read only, or to approve agents' calls too, which no other token does. A page of its own, as Linear's; New token is a composer.

type Scope = 'read' | 'write' | 'approve';
type Token = {
  id: string;
  name: string;
  scope: Scope;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
};
type Made = Token & { token: string };

const DAY = 24 * 60 * 60 * 1000;
const EXPIRY: { value: string; label: Key }[] = [
  { value: '7', label: 'settings.tokens.days7' },
  { value: '30', label: 'settings.tokens.days30' },
  { value: '90', label: 'settings.tokens.days90' },
  { value: '365', label: 'settings.tokens.year' },
  { value: 'custom', label: 'settings.tokens.custom' },
  { value: 'never', label: 'settings.tokens.noExpiry' },
];
const scopeKey: Record<Scope, Key> = {
  write: 'settings.tokens.write',
  read: 'settings.tokens.read',
  approve: 'settings.tokens.approve',
};
const scopeLabel = (scope: Scope) => t(scopeKey[scope]);
const expiryLabel = (value: string) => {
  const option = EXPIRY.find((o) => o.value === value);
  return option ? t(option.label) : '';
};

/** The days a custom expiry asks for, or undefined while it is not a whole number up to 365. */
function customDays(text: string): number | undefined {
  const days = Number(text);
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : undefined;
}

export function ApiTokensPage() {
  const [tokens, setTokens] = useState<Token[]>();
  const [error, setError] = useState<string>();
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => {
    setError(undefined);
    api<{ tokens: Token[] }>('/api/me/tokens').then(
      (data) => setTokens(data.tokens),
      (caught) => setError(asApiError(caught).message),
    );
  }, []);
  useEffect(load, [load]);

  async function revoke(id: string) {
    try {
      await api(`/api/me/tokens/${id}`, { method: 'DELETE' });
      setTokens((was) => was?.filter((token) => token.id !== id));
    } catch (caught) {
      setError(asApiError(caught).message);
    }
  }

  const newToken = (
    <Button variant="primary" onClick={() => setCreating(true)}>
      <Plus aria-hidden="true" className="size-3.5" />
      {t('settings.tokens.new')}
    </Button>
  );
  return (
    <>
      <PageHeader
        title={t('shell.apiTokens')}
        titleIn="bar"
        phoneBack={{ label: t('shell.more'), to: '/more' }}
        actions={tokens?.length ? newToken : undefined}
      />
      <div className={cn('pt-6 pb-24 max-md:pt-2', frame.wide)}>
        <p className="mb-4 max-w-[72ch] text-ink-2">{t('settings.tokens.intro')}</p>
        {error && !tokens ? (
          <ErrorState title={t('settings.tokens.loadFailed')} onRetry={load}>
            {error}
          </ErrorState>
        ) : !tokens ? (
          <LoadingState label={t('settings.tokens.loading')} />
        ) : tokens.length === 0 ? (
          <EmptyState title={t('settings.tokens.empty')} action={newToken}>
            {t('settings.tokens.emptyText')}
          </EmptyState>
        ) : (
          <>
            {error && <p className="mb-3 text-small text-failed">{error}</p>}
            <Tokens tokens={tokens} onRevoke={(id) => void revoke(id)} />
          </>
        )}
      </div>
      <NewTokenDialog
        open={creating}
        onOpenChange={setCreating}
        onMade={(token) => setTokens((was) => [token, ...(was ?? [])])}
      />
    </>
  );
}

function Tokens(props: { tokens: Token[]; onRevoke: (id: string) => void }) {
  return (
    <Table
      phoneList
      aria-label={t('settings.tokens.table')}
      className="-mx-3 w-[calc(100%+24px)] table-fixed"
    >
      <colgroup>
        <col />
        <col className="w-52" />
        <col className="w-44" />
        <col className="w-40 max-lg:hidden" />
        <col className="w-12" />
      </colgroup>
      <thead>
        <TableRow>
          <TableHead>{t('settings.name')}</TableHead>
          <TableHead>{t('settings.tokens.access')}</TableHead>
          <TableHead>{t('settings.tokens.expires')}</TableHead>
          <TableHead className="max-lg:hidden">{t('settings.tokens.lastUsed')}</TableHead>
          <TableHead>
            <span className="sr-only">{t('common.actions')}</span>
          </TableHead>
        </TableRow>
      </thead>
      <tbody>
        {props.tokens.map((token) => (
          <TableRow key={token.id}>
            <TableCell data-lead className="md:hidden">
              <span className={cn(leadTile, 'grid place-items-center bg-selected text-ink-2')}>
                <KeyRound aria-hidden="true" className="size-4.5" />
              </span>
            </TableCell>
            <TableCell primary className="font-medium">
              <span className="flex min-w-0 items-center gap-2">
                <KeyRound aria-hidden="true" className="size-4 shrink-0 text-ink-3 max-md:hidden" />
                <span className="truncate">{token.name}</span>
              </span>
            </TableCell>
            <TableCell className="text-ink-2">{scopeLabel(token.scope)}</TableCell>
            <TableCell>
              <Expiry at={token.expiresAt} />
            </TableCell>
            {/* A phone has no room for when it was used: the menu and the date say enough. */}
            <TableCell className="text-ink-3 max-lg:hidden">
              {token.lastUsedAt
                ? t('settings.tokens.used', { when: timeAgo(token.lastUsedAt) })
                : t('settings.tokens.made', { when: formatDate(token.createdAt) })}
            </TableCell>
            <TableCell data-menu className="py-0 pr-2 text-right">
              <M.DropdownMenu>
                <M.DropdownMenuTrigger asChild>
                  <Button
                    variant="quiet"
                    size="icon-sm"
                    aria-label={t('common.actionsFor', { what: token.name })}
                  >
                    <Ellipsis />
                  </Button>
                </M.DropdownMenuTrigger>
                <M.DropdownMenuContent align="end">
                  <M.DropdownMenuItem variant="danger" onSelect={() => props.onRevoke(token.id)}>
                    {t('settings.tokens.revoke')}
                  </M.DropdownMenuItem>
                </M.DropdownMenuContent>
              </M.DropdownMenu>
            </TableCell>
          </TableRow>
        ))}
      </tbody>
    </Table>
  );
}

function Expiry(props: { at: string | null }) {
  if (!props.at) return <span className="text-ink-3">{t('settings.tokens.noExpiry')}</span>;
  const past = new Date(props.at).getTime() <= Date.now();
  return (
    <span className={past ? 'text-failed' : 'text-ink-2'}>
      {t(past ? 'settings.tokens.expiredOn' : 'settings.tokens.expiresOn', {
        date: formatDate(props.at),
      })}
    </span>
  );
}

/** New token as a composer, as New task: its name large, its expiry and access as chips. */
function NewTokenDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMade: (token: Made) => void;
}) {
  return (
    <D.Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <D.DialogContent
        size="wide"
        className={D.composer}
        onOpenAutoFocus={(event) => {
          const name = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(
            '[data-field="name"]',
          );
          if (!name) return;
          event.preventDefault();
          name.focus();
        }}
      >
        {/* Mounted only while open: every opening starts a new token. */}
        <NewTokenForm onMade={props.onMade} />
      </D.DialogContent>
    </D.Dialog>
  );
}

function NewTokenForm(props: { onMade: (token: Made) => void }) {
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('30');
  const [custom, setCustom] = useState('180');
  const [scope, setScope] = useState<Scope>('write');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [unnamed, setUnnamed] = useState(false);
  const [made, setMade] = useState<Made>();
  const form = useRef<HTMLFormElement>(null);

  const days =
    expiry === 'never' ? null : expiry === 'custom' ? customDays(custom) : Number(expiry);
  async function create(event: FormEvent) {
    event.preventDefault();
    if (pending || days === undefined) return;
    // The name reads as the dialog's heading: Create says what is missing rather than staying
    // grey without a reason.
    if (name.trim() === '') {
      setUnnamed(true);
      form.current?.querySelector<HTMLElement>('[data-field="name"]')?.focus();
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      const token = await api<Made>('/api/me/tokens', {
        method: 'POST',
        body: { name, scope, expiresInDays: days },
      });
      setMade(token);
      props.onMade(token);
    } catch (caught) {
      setError(asApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  const header = (title: string) => (
    // A phone's sheet has Cancel on the left and the title in the middle; a wide screen, the
    // title on the left and a close button on the right.
    <div className="flex items-center gap-2 pt-3 pr-3 pl-5 max-md:grid max-md:grid-cols-[1fr_auto_1fr] max-md:border-b max-md:border-line max-md:px-2 max-md:py-2">
      <D.DialogClose asChild>
        <Button variant="quiet" type="button" className="justify-self-start md:hidden">
          {t(made ? 'common.close' : 'common.cancel')}
        </Button>
      </D.DialogClose>
      <D.DialogTitle className="text-ui text-ink-2 max-md:text-section max-md:text-ink">
        {title}
      </D.DialogTitle>
      <D.DialogDescription className="sr-only">
        {t('settings.tokens.dialogDescription')}
      </D.DialogDescription>
      <D.DialogClose asChild>
        <Button
          variant="quiet"
          size="icon-sm"
          type="button"
          aria-label={t('common.close')}
          className="ml-auto max-md:hidden"
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </D.DialogClose>
    </div>
  );

  if (made) {
    const command = `claude mcp add --transport http agentome ${window.location.origin}/mcp/manage --header "Authorization: Bearer ${made.token}"`;
    return (
      <div className="flex flex-col">
        {header(t('settings.tokens.new'))}
        <div className="grid gap-3 px-5 pt-3 pb-5 max-md:px-4 max-md:pt-4">
          <p className="text-title">{t('settings.tokens.ready', { name: made.name })}</p>
          <p className="text-ink-2">{t('settings.tokens.copyNow')}</p>
          <Copyable label={t('settings.tokens.copyToken')} value={made.token} />
          {/* An assistant is not given a token that approves: what an agent wrote could steer it. */}
          {made.scope !== 'approve' && (
            <>
              <p className="mt-2 text-small text-ink-2">{t('settings.tokens.connect')}</p>
              <Copyable label={t('settings.tokens.copyCommand')} value={command} />
            </>
          )}
        </div>
        <div className="flex justify-end border-t border-line py-3 pr-4 pl-5 max-md:px-4">
          <D.DialogClose asChild>
            <Button variant="primary">{t('common.done')}</Button>
          </D.DialogClose>
        </div>
      </div>
    );
  }

  return (
    <form
      ref={form}
      onSubmit={(event) => void create(event)}
      noValidate
      className="flex flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        form.current?.requestSubmit();
      }}
    >
      {header(t('settings.tokens.new'))}
      <div className="grid gap-1.5 px-5 pt-3 max-md:px-4 max-md:pt-4">
        <input
          data-field="name"
          aria-label={t('settings.tokens.name')}
          placeholder={t('settings.tokens.name')}
          maxLength={100}
          value={name}
          aria-invalid={unnamed || undefined}
          aria-describedby={unnamed ? 'token-name-missing' : undefined}
          className="bg-transparent text-title text-ink outline-none placeholder:text-ink-3"
          onChange={(event) => {
            setName(event.target.value);
            setUnnamed(false);
          }}
        />
        <p className="text-read text-ink-3">{t('settings.tokens.nameHint')}</p>
      </div>
      <div className="grid gap-3 px-5 pt-4 pb-4 max-md:px-4">
        <div
          role="group"
          aria-label={t('settings.tokens.about')}
          className="flex flex-wrap gap-1.5"
        >
          <Select value={expiry} onValueChange={setExpiry}>
            <SelectChip aria-label={`${t('settings.tokens.expires')}: ${expiryLabel(expiry)}`}>
              <CalendarClock aria-hidden="true" className="text-ink-3" />
              <span className="truncate">{expiryLabel(expiry)}</span>
            </SelectChip>
            <SelectContent>
              {EXPIRY.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {t(option.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {expiry === 'custom' && (
            <label className={cn(fieldChip, 'cursor-text', days === undefined && 'border-failed')}>
              <input
                aria-label={t('settings.tokens.daysLabel')}
                aria-invalid={days === undefined || undefined}
                inputMode="numeric"
                value={custom}
                onChange={(event) => setCustom(event.target.value.trim())}
                className="w-9 bg-transparent text-right outline-none"
              />
              <span className="text-ink-2">{t('settings.tokens.daysUnit')}</span>
            </label>
          )}
          <Select value={scope} onValueChange={(value) => setScope(value as Scope)}>
            <SelectChip aria-label={`${t('settings.tokens.access')}: ${scopeLabel(scope)}`}>
              <ShieldCheck aria-hidden="true" className="text-ink-3" />
              <span className="truncate">{scopeLabel(scope)}</span>
            </SelectChip>
            <SelectContent>
              <SelectItem value="write" description={t('settings.tokens.writeHint')}>
                {t('settings.tokens.write')}
              </SelectItem>
              <SelectItem value="read" description={t('settings.tokens.readHint')}>
                {t('settings.tokens.read')}
              </SelectItem>
              <SelectItem value="approve" description={t('settings.tokens.approveHint')}>
                {t('settings.tokens.approve')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {expiry === 'custom' && days === undefined && (
          <p className="text-small text-failed">{t('settings.tokens.customRange')}</p>
        )}
        {unnamed && (
          <p id="token-name-missing" className="text-small text-failed">
            {t('settings.tokens.nameFirst')}
          </p>
        )}
        {error && <p className="text-small text-failed">{error}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-3 pr-4 pl-5 max-md:px-4">
        <p className="flex min-w-0 items-center gap-2 text-small text-ink-3">
          <CalendarClock aria-hidden="true" className="size-3.5 shrink-0" />
          {until(days)}
        </p>
        <Button
          variant="primary"
          type="submit"
          disabled={pending || days === undefined}
          title="⌘↵"
          className="ml-auto"
        >
          {t(pending ? 'common.creating' : 'settings.tokens.create')}
        </Button>
      </div>
    </form>
  );
}

/** Under the chips: the date a new token would stop, from today. */
function until(days: number | null | undefined): string {
  if (days === undefined) return t('settings.tokens.pickHowLong');
  if (days === null) return t('settings.tokens.untilRevoked');
  return t('settings.tokens.worksUntil', {
    date: formatDate(new Date(Date.now() + days * DAY).toISOString()),
  });
}
