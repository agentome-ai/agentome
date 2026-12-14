import { Cpu, Ellipsis, Laptop, type LucideIcon, Server } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { timeAgo } from '../api';
import { type Key, locale, t, tn } from '../i18n';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { useMe } from '../session';
import { PlaceSection } from './place-section';
import { Copyable } from '../ui/copyable';
import * as D from '../ui/dialog';
import * as M from '../ui/dropdown-menu';
import { Input } from '../ui/input';
import { Presence, Status } from '../ui/status';
import { Table, TableCell, TableHead, TableRow } from '../ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { leadTile } from '../ui/tint';
import {
  api,
  ApiError,
  isOnline,
  signedOutNote,
  toApiError,
  useSeats,
  waitsForSandbox,
  type Seat,
} from './seats-data';

type Pairing = {
  code: string;
  expiresAt: string;
  command: string;
  /** The same in PowerShell; null where `command` is a checkout's. */
  windowsCommand: string | null;
  checkout: boolean;
};

const kinds: Record<Seat['kind'], [Key, LucideIcon]> = {
  'subscription-laptop': ['admin.seats.kind.laptop', Laptop],
  'api-server': ['admin.seats.kind.api', Server],
  'local-model': ['admin.seats.kind.local', Cpu],
  'subscription-server': ['admin.seats.kind.place', Server],
};

// [label, <col> width, cell classes]. The kind is the name's icon. On narrow screens Last seen
// gives way; the <col> and its cells hide together, so the cells after keep their columns. A
// phone reads the table as a list: status and activity under the name, or when it was last seen.
const columns: [Key | '', string, string][] = [
  ['settings.name', '', 'font-medium'],
  ['admin.seats.status', 'w-28', ''],
  ['admin.seats.lastSeen', 'w-32 max-lg:hidden', 'text-ink-2 max-lg:hidden'],
  ['admin.seats.activity', 'w-60 2xl:w-76', ''],
  ['', 'w-14', ''],
];

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false });

function lastSeen(seat: Seat): string {
  if (!seat.lastSeenAt) return t('admin.seats.never');
  const ago = timeAgo(seat.lastSeenAt);
  return ago.charAt(0).toUpperCase() + ago.slice(1);
}

/**
 * Admin → Computers: the computers that run the person's agents, and how to connect another.
 * The API calls them seats; the page says what they are.
 */
export function SeatsPage() {
  const { seats, error, reload } = useSeats();
  const [connecting, setConnecting] = useState(false);
  // Off (AGENTOME_COMPUTERS=false), agents run only on the server: nobody connects a computer,
  // and an admin's code connects only the server seat.
  const [computers, setComputers] = useState(true);
  const admin = useMe().role === 'admin';
  const [renaming, setRenaming] = useState<Seat | null>(null);
  const [revoking, setRevoking] = useState<Seat | null>(null);
  const [removing, setRemoving] = useState<Seat | null>(null);
  const [updating, setUpdating] = useState<Seat | null>(null);
  const [sandboxing, setSandboxing] = useState<Seat | null>(null);
  // The dialogs open from a row menu or the header, not from a DialogTrigger, so they hand
  // focus back themselves: to the row's menu button, or to Connect a computer.
  const row = useRef('');
  const refocus = (event: Event) => {
    event.preventDefault();
    const rowButton = document.querySelector<HTMLElement>(`[data-actions="${row.current}"]`);
    (rowButton ?? document.querySelector<HTMLElement>('[data-connect]'))?.focus();
  };
  const connect = (
    <Button
      variant="primary"
      data-connect
      onClick={() => {
        row.current = '';
        setConnecting(true);
      }}
    >
      {t(computers ? 'admin.seats.connect' : 'admin.seats.connectServer')}
    </Button>
  );
  const canConnect = computers || admin;

  return (
    <>
      <PageHeader
        title={t('shell.computers')}
        // A member reaches the page from their menu: Admin is not theirs to go back to.
        crumbs={admin ? [{ label: t('section.admin'), to: '/admin' }] : undefined}
        phoneBack={admin ? undefined : { label: t('shell.more'), to: '/more' }}
        actions={seats?.length && canConnect ? connect : undefined}
      />
      <div className={cn('pt-4 pb-24', frame.wide)}>
        <PlaceSection onComputers={setComputers} admin={admin} />
        <p className="mb-4 max-w-[72ch] text-read text-ink-2">
          {t(computers ? 'admin.seats.intro' : 'admin.seats.introServer')}
        </p>
        {seats === null && error ? (
          <ErrorState title={t('admin.seats.loadFailed')} onRetry={() => void reload()}>
            {error.message}
          </ErrorState>
        ) : seats === null ? (
          <LoadingState label={t('admin.seats.loading')} />
        ) : seats.length === 0 ? (
          <EmptyState title={t('admin.seats.empty')} action={canConnect ? connect : undefined}>
            {t(computers ? 'admin.seats.emptyText' : 'admin.seats.emptyServer')}
          </EmptyState>
        ) : (
          <SeatsTable
            seats={seats}
            onAction={(seat, action) => {
              row.current = seat.id;
              const open = {
                settings: setRenaming,
                revoke: setRevoking,
                remove: setRemoving,
                update: setUpdating,
                sandbox: setSandboxing,
              };
              open[action](seat);
            }}
          />
        )}
        {admin && seats !== null && !seats.some(isServerSeat) && (
          <ServerSeatNote
            onConnect={() => {
              row.current = '';
              setConnecting(true);
            }}
          />
        )}
      </div>
      <ConnectDialog
        open={connecting}
        computers={computers}
        onCloseAutoFocus={refocus}
        onOpenChange={(open) => {
          setConnecting(open);
          if (!open) void reload();
        }}
      />
      <SettingsDialog
        seat={renaming}
        onClose={() => setRenaming(null)}
        onDone={reload}
        onCloseAutoFocus={refocus}
      />
      <UpdateDialog
        seat={updating}
        onClose={() => {
          setUpdating(null);
          void reload();
        }}
        onCloseAutoFocus={refocus}
      />
      <SandboxDialog
        seat={sandboxing}
        onClose={() => setSandboxing(null)}
        onDone={reload}
        onCloseAutoFocus={refocus}
      />
      <RemoveDialog
        seat={removing}
        onClose={() => setRemoving(null)}
        onDone={reload}
        onCloseAutoFocus={refocus}
      />
      <RevokeDialog
        seat={revoking}
        onClose={() => setRevoking(null)}
        onDone={reload}
        onCloseAutoFocus={refocus}
      />
    </>
  );
}

const isServerSeat = (seat: Seat) => seat.kind === 'api-server' && seat.status === 'active';

/**
 * What an admin sees while no server seat is connected: what it is, that agents set to work by
 * themselves wait for it, and how to start it. A place looks like one, and is not.
 */
function ServerSeatNote(props: { onConnect: () => void }) {
  return (
    <section aria-labelledby="server-seat-heading" className="mt-8">
      <div className="max-w-[72ch] border-t border-line pt-4">
        <h2 id="server-seat-heading" className="flex items-center gap-2 text-section text-ink">
          <Server aria-hidden="true" className="size-4 text-ink-3" />
          {t('admin.seats.serverSeat')}
          <span className="font-normal text-ink-3">· {t('admin.seats.notConnected')}</span>
        </h2>
        <p className="mt-2 text-read text-ink-2">
          {tn('admin.seats.serverSeatText', {
            mode: (
              <strong className="font-medium text-ink">{t('admin.seats.serverSeatMode')}</strong>
            ),
          })}
        </p>
        <p className="mt-2 text-read text-ink-2">
          {tn('admin.seats.serverSeatHow', {
            compose: <code>compose.yaml</code>,
            command: <code>docker compose --profile server-seat up -d</code>,
          })}
        </p>
        <div className="mt-3">
          <Button onClick={props.onConnect}>{t('admin.seats.connectServerSeat')}</Button>
        </div>
      </div>
    </section>
  );
}

function SeatsTable(props: {
  seats: Seat[];
  onAction: (seat: Seat, action: 'settings' | 'revoke' | 'remove' | 'update' | 'sandbox') => void;
}) {
  const admin = useMe().role === 'admin';
  return (
    <Table phoneList className="-mx-3 w-[calc(100%+24px)] table-fixed">
      <colgroup>
        {columns.map(([label, width]) => (
          <col key={label || 'actions'} className={width} />
        ))}
      </colgroup>
      <thead>
        <TableRow>
          {columns.map(([label, , className]) => (
            <TableHead key={label || 'actions'} className={className}>
              {label ? t(label) : <span className="sr-only">{t('common.actions')}</span>}
            </TableHead>
          ))}
        </TableRow>
      </thead>
      <tbody>
        {props.seats.map((seat) => {
          const revoked = seat.status === 'revoked';
          const online = isOnline(seat);
          const signedOut = signedOutNote(seat);
          // A revoked seat stays in the list as a record, faint in every cell.
          const cell = (column: number) => cn(columns[column]?.[2], revoked && 'text-ink-3');
          const [kind, Kind] = kinds[seat.kind];
          return (
            <TableRow key={seat.id}>
              <TableCell data-lead className="md:hidden">
                <span
                  className={cn(
                    leadTile,
                    'grid place-items-center bg-selected text-ink-2',
                    revoked && 'text-ink-3',
                  )}
                >
                  <Kind className="size-4.5" />
                </span>
              </TableCell>
              <TableCell primary className={cell(0)}>
                <span className="flex min-w-0 items-center gap-2">
                  <Kind className="size-4 shrink-0 text-ink-3 max-md:hidden" />
                  <span className="truncate">{seat.name}</span>
                  {/* A place and the server seat look alike: the kind is said for both. */}
                  {seat.kind === 'api-server' || seat.kind === 'subscription-server' ? (
                    <span className="shrink-0 font-normal text-ink-3">
                      <span className="sr-only">, </span>
                      {t(kind)}
                    </span>
                  ) : (
                    <span className="sr-only">, {t(kind)}</span>
                  )}
                </span>
              </TableCell>
              <TableCell>
                {revoked ? (
                  <span className="text-ink-3">{t('admin.seats.revoked')}</span>
                ) : (
                  <Presence online={online} className={cn(!online && 'text-ink-2')}>
                    {t(online ? 'admin.online' : 'admin.offline')}
                  </Presence>
                )}
              </TableCell>
              {/* A phone says when an offline computer was last seen; an online one, what it does. */}
              <TableCell className={cn(cell(2), online ? 'max-md:hidden' : 'max-md:block')}>
                {lastSeen(seat)}
              </TableCell>
              <TableCell className={columns[3]?.[2]}>
                {seat.activeRun ? (
                  <Status status="running">
                    {t('admin.runningAgent', { agent: seat.activeRun.agentName })}
                  </Status>
                ) : waitsForSandbox(seat) ? (
                  // Windows: its runs wait in the queue until an admin allows it (the row's menu).
                  <span className="text-ink-2">{t('admin.seats.waitingAdmin')}</span>
                ) : signedOut ? (
                  // Its runs wait in the queue until the person signs in on that computer.
                  <span className="text-ink-2">{signedOut}</span>
                ) : seat.updateCommand ? (
                  // It still takes runs; the row's menu has the command that updates it.
                  <span className="text-ink-2">{t('admin.seats.outdated')}</span>
                ) : (
                  online && <span className="text-ink-3">{t('admin.seats.ready')}</span>
                )}
              </TableCell>
              <TableCell data-menu className="py-0 pr-2 text-right">
                <M.DropdownMenu>
                  <M.DropdownMenuTrigger asChild>
                    <Button
                      variant="quiet"
                      size="icon-sm"
                      aria-label={t('common.actionsFor', { what: seat.name })}
                      data-actions={seat.id}
                    >
                      <Ellipsis />
                    </Button>
                  </M.DropdownMenuTrigger>
                  <M.DropdownMenuContent align="end">
                    {revoked ? (
                      // A record once revoked: the one thing left to do with it is to let it go.
                      <M.DropdownMenuItem onSelect={() => props.onAction(seat, 'remove')}>
                        {t('admin.seats.removeFromList')}
                      </M.DropdownMenuItem>
                    ) : (
                      <>
                        {seat.updateCommand && (
                          <M.DropdownMenuItem onSelect={() => props.onAction(seat, 'update')}>
                            {t('admin.seats.update')}
                          </M.DropdownMenuItem>
                        )}
                        {admin && seat.sandbox.none && (
                          <M.DropdownMenuItem onSelect={() => props.onAction(seat, 'sandbox')}>
                            {t(
                              seat.sandbox.allowedAt
                                ? 'admin.seats.stopNoSandbox'
                                : 'admin.seats.allowNoSandbox',
                            )}
                          </M.DropdownMenuItem>
                        )}
                        <M.DropdownMenuItem onSelect={() => props.onAction(seat, 'settings')}>
                          {t('shell.settings')}
                        </M.DropdownMenuItem>
                        <M.DropdownMenuSeparator />
                        <M.DropdownMenuItem
                          variant="danger"
                          onSelect={() => props.onAction(seat, 'revoke')}
                        >
                          {t('admin.seats.revoke')}
                        </M.DropdownMenuItem>
                      </>
                    )}
                  </M.DropdownMenuContent>
                </M.DropdownMenu>
              </TableCell>
            </TableRow>
          );
        })}
      </tbody>
    </Table>
  );
}

function ConnectDialog(props: {
  /** Off, the code connects only the server seat. */
  computers: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const admin = useMe().role === 'admin';
  const [pairing, setPairing] = useState<Pairing | ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Every opening makes a new code: an earlier one may have expired or been used.
  useEffect(() => {
    if (!props.open) return;
    let current = true;
    setPairing(null);
    api<Pairing>('/api/seats/pairing-codes', { method: 'POST' }).then(
      (made) => current && setPairing(made),
      (error: unknown) => current && setPairing(toApiError(error)),
    );
    return () => {
      current = false;
    };
  }, [props.open, attempt]);

  return (
    <D.Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <D.DialogContent size="wide" onCloseAutoFocus={props.onCloseAutoFocus}>
        <D.DialogTitle>
          {t(props.computers ? 'admin.seats.connect' : 'admin.seats.connectServer')}
        </D.DialogTitle>
        <D.DialogDescription>
          {t(props.computers ? 'admin.seats.connectText' : 'admin.seats.connectServerText')}
        </D.DialogDescription>
        {pairing === null ? (
          <p role="status" className="py-6 text-ink-2">
            {t('admin.seats.creatingCode')}
          </p>
        ) : pairing instanceof ApiError ? (
          <ErrorState title={t('admin.seats.codeFailed')} onRetry={() => setAttempt((n) => n + 1)}>
            {pairing.message}
          </ErrorState>
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
            <div>
              <p className="font-mono text-name font-normal tracking-[0.06em] [font-variant-numeric:slashed-zero]">
                {pairing.code}
              </p>
              <p className="mt-1 text-small text-ink-3">
                {t('admin.seats.worksOnce', { time: time(pairing.expiresAt) })}
              </p>
            </div>
            {!props.computers ? null : !pairing.windowsCommand ? (
              <div>
                <Copyable label={t('settings.tokens.copyCommand')} value={pairing.command} />
                {pairing.checkout && (
                  <p className="mt-2 text-small text-ink-3">{t('admin.seats.checkout')}</p>
                )}
              </div>
            ) : (
              <Tabs defaultValue={windowsBrowser() ? 'windows' : 'unix'} className="grid gap-3">
                <TabsList aria-label={t('admin.seats.system')}>
                  <TabsTrigger value="unix">{t('admin.seats.unix')}</TabsTrigger>
                  <TabsTrigger value="windows">Windows</TabsTrigger>
                </TabsList>
                <TabsContent value="unix">
                  <Copyable label={t('settings.tokens.copyCommand')} value={pairing.command} />
                </TabsContent>
                <TabsContent value="windows" className="grid gap-2">
                  <Copyable
                    label={t('settings.tokens.copyCommand')}
                    value={pairing.windowsCommand}
                  />
                  <p className="text-small text-ink-3">{t('admin.seats.windows')}</p>
                </TabsContent>
              </Tabs>
            )}
            {/* An admin's code also connects the server seat, for agents set to the server. */}
            {admin && (
              <div className={cn('grid gap-2', props.computers && 'border-t border-line pt-4')}>
                {props.computers && (
                  <p className="text-small text-ink-2">{t('admin.seats.orServer')}</p>
                )}
                <Copyable
                  label={t('settings.tokens.copyCommand')}
                  value={`docker compose run --rm seat connect ${pairing.code} --server http://app:3000`}
                />
              </div>
            )}
          </div>
        )}
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button>{t('common.done')}</Button>
          </D.DialogClose>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}

/** Whether this browser is on Windows: the Connect dialog opens on the Windows command there. */
const windowsBrowser = () => /Windows/.test(navigator.userAgent);

type RowDialogProps = {
  seat: Seat | null;
  onClose: () => void;
  onDone: () => Promise<void>;
  onCloseAutoFocus: (event: Event) => void;
};

/** A row dialog's request: on success the list reloads and the dialog closes; on failure it stays with the error. */
function useRowAction(props: RowDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setError(null), [props.seat]);
  async function run(request: () => Promise<unknown>) {
    setBusy(true);
    try {
      await request();
      await props.onDone();
      props.onClose();
    } catch (failure) {
      setError(toApiError(failure).message);
    } finally {
      setBusy(false);
    }
  }
  return { error, setError, busy, run };
}

/** The seat's name, and how long the computer may stand without a person before it takes no runs. */
function SettingsDialog(props: RowDialogProps) {
  const [name, setName] = useState('');
  const [idle, setIdle] = useState('15');
  const action = useRowAction(props);
  useEffect(() => {
    setName(props.seat?.name ?? '');
    setIdle(String(props.seat?.idleMinutes ?? 15));
  }, [props.seat]);

  function save(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return action.setError(t('admin.seats.nameMissing'));
    const idleMinutes = Number(idle);
    if (!Number.isInteger(idleMinutes) || idleMinutes < 5 || idleMinutes > 120) {
      return action.setError(t('admin.seats.idleRange'));
    }
    const body = JSON.stringify({ name, idleMinutes });
    void action.run(() => api(`/api/seats/${props.seat?.id}`, { method: 'PATCH', body }));
  }

  return (
    <D.Dialog open={props.seat !== null} onOpenChange={(open) => !open && props.onClose()}>
      <D.DialogContent onCloseAutoFocus={props.onCloseAutoFocus}>
        <form onSubmit={save} className="grid gap-4">
          <D.DialogTitle>
            {t('admin.seats.settingsOf', { name: props.seat?.name ?? '' })}
          </D.DialogTitle>
          <D.DialogDescription>{t('admin.seats.settingsText')}</D.DialogDescription>
          <div className="grid gap-1.5">
            <label htmlFor="seat-name" className="font-medium">
              {t('settings.name')}
            </label>
            <Input
              id="seat-name"
              value={name}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={action.error ? true : undefined}
              aria-describedby={action.error ? 'seat-error' : undefined}
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="seat-idle" className="font-medium">
              {t('admin.seats.idle')}
            </label>
            <Input
              id="seat-idle"
              inputMode="numeric"
              value={idle}
              className="w-28"
              onChange={(event) => setIdle(event.target.value)}
              aria-describedby={action.error ? 'seat-error' : 'seat-idle-hint'}
            />
            <p id="seat-idle-hint" className="text-small text-ink-3">
              {t('admin.seats.idleHint')}
            </p>
          </div>
          {action.error && (
            <p id="seat-error" className="text-small text-failed">
              {action.error}
            </p>
          )}
          <D.DialogFooter>
            <D.DialogClose asChild>
              <Button variant="quiet" type="button">
                {t('common.cancel')}
              </Button>
            </D.DialogClose>
            <Button variant="primary" type="submit" disabled={action.busy}>
              {t('common.save')}
            </Button>
          </D.DialogFooter>
        </form>
      </D.DialogContent>
    </D.Dialog>
  );
}

/**
 * The command that brings a computer's worker up to the server's. A person runs it there: the
 * server never puts a worker on a computer by itself.
 */
function UpdateDialog(props: Omit<RowDialogProps, 'onDone'>) {
  const seat = props.seat;
  const laptop = seat?.kind === 'subscription-laptop';
  return (
    <D.Dialog open={seat !== null} onOpenChange={(open) => !open && props.onClose()}>
      <D.DialogContent size="wide" onCloseAutoFocus={props.onCloseAutoFocus}>
        <D.DialogTitle>{t('admin.seats.updateOn', { name: seat?.name ?? '' })}</D.DialogTitle>
        <D.DialogDescription>
          {t(laptop ? 'admin.seats.updateLaptop' : 'admin.seats.updateServer')}
        </D.DialogDescription>
        <Copyable label={t('settings.tokens.copyCommand')} value={seat?.updateCommand ?? ''} />
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button>{t('common.done')}</Button>
          </D.DialogClose>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}

/**
 * An admin's decision for a Windows computer: Windows has no sandbox, so the agent's commands
 * there read what its person can read and reach what the computer reaches.
 */
function SandboxDialog(props: RowDialogProps) {
  const action = useRowAction(props);
  const seat = props.seat;
  const allowed = seat?.sandbox.allowedAt != null;
  const decide = () =>
    action.run(() =>
      api(`/api/seats/${seat?.id}/sandbox`, {
        method: 'PUT',
        body: JSON.stringify({ allowed: !allowed }),
      }),
    );
  return (
    <D.Dialog open={seat !== null} onOpenChange={(open) => !open && props.onClose()}>
      <D.DialogContent onCloseAutoFocus={props.onCloseAutoFocus}>
        <D.DialogTitle>
          {t(allowed ? 'admin.seats.stopQ' : 'admin.seats.allowQ', { name: seat?.name ?? '' })}
        </D.DialogTitle>
        <D.DialogDescription>
          {allowed
            ? `${seat?.activeRun ? t('admin.seats.stopsCancelled', { agent: seat.activeRun.agentName }) : t('admin.seats.stops')} ${t('admin.seats.stopsStays')}`
            : t('admin.seats.allowText', {
                owner: seat?.owner.name ?? '',
              })}
        </D.DialogDescription>
        {action.error && (
          <p role="alert" className="text-failed">
            {action.error}
          </p>
        )}
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button variant="quiet">{t('common.cancel')}</Button>
          </D.DialogClose>
          <Button
            variant={allowed ? 'danger' : 'primary'}
            disabled={action.busy}
            onClick={() => void decide()}
          >
            {t(allowed ? 'admin.seats.stopRuns' : 'admin.seats.allowRuns')}
          </Button>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}

/** Lets a revoked seat go from the list; its runs keep naming it. */
function RemoveDialog(props: RowDialogProps) {
  const action = useRowAction(props);
  const seat = props.seat;
  return (
    <D.Dialog open={seat !== null} onOpenChange={(open) => !open && props.onClose()}>
      <D.DialogContent onCloseAutoFocus={props.onCloseAutoFocus}>
        <D.DialogTitle>{t('admin.seats.removeQ', { name: seat?.name ?? '' })}</D.DialogTitle>
        <D.DialogDescription>{t('admin.seats.removeText')}</D.DialogDescription>
        {action.error && (
          <p role="alert" className="text-failed">
            {action.error}
          </p>
        )}
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button variant="quiet">{t('common.cancel')}</Button>
          </D.DialogClose>
          <Button
            variant="primary"
            disabled={action.busy}
            onClick={() =>
              void action.run(() => api(`/api/seats/${seat?.id}/remove`, { method: 'POST' }))
            }
          >
            {t('admin.seats.remove')}
          </Button>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}

function RevokeDialog(props: RowDialogProps) {
  const action = useRowAction(props);
  const seat = props.seat;
  return (
    <D.Dialog open={seat !== null} onOpenChange={(open) => !open && props.onClose()}>
      <D.DialogContent onCloseAutoFocus={props.onCloseAutoFocus}>
        <D.DialogTitle>{t('admin.seats.revokeQ', { name: seat?.name ?? '' })}</D.DialogTitle>
        <D.DialogDescription>
          {seat?.activeRun
            ? t('admin.seats.revokeRun', { agent: seat.activeRun.agentName })
            : t('admin.seats.revokeText')}
        </D.DialogDescription>
        {action.error && (
          <p role="alert" className="text-failed">
            {action.error}
          </p>
        )}
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button variant="quiet">{t('common.cancel')}</Button>
          </D.DialogClose>
          <Button
            variant="danger"
            disabled={action.busy}
            onClick={() =>
              void action.run(() => api(`/api/seats/${seat?.id}`, { method: 'DELETE' }))
            }
          >
            {t('admin.seats.revoke')}
          </Button>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}
