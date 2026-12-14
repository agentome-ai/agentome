import { Ellipsis, Mail } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type ApiError, api, asApiError, formatDate, type Role } from '../api';
import { TransferAgentsDialog } from '../agents/transfer-dialog';
import { type Key, t } from '../i18n';
import { ApiErrorState, useMe } from '../session';
import { isOnline, useSeats, type Seat } from './seats-data';
import { Link } from 'react-router';
import { Presence, Status } from '../ui/status';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import * as D from '../ui/dialog';
import * as M from '../ui/dropdown-menu';
import { leadTile, PersonAvatar } from '../ui/tint';
import { Field, FormError } from '../ui/field';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Table, TableCell, TableHead, TableRow } from '../ui/table';

type Person = { id: string; name: string; email: string; role: Role; disabledAt: string | null };
type Invitation = {
  id: string;
  role: Role;
  email: string | null;
  invitedBy: string;
  expiresAt: string;
};
type Confirmation = {
  title: string;
  description: string;
  action: string;
  /** Only what takes something away is in red. */
  variant?: 'primary' | 'danger';
  run: () => Promise<unknown>;
};

const roleKey: Record<Role, Key> = {
  admin: 'admin.role.admin',
  member: 'admin.role.member',
};
const roleLabel = (role: Role) => t(roleKey[role]);

export function PeoplePage() {
  const me = useMe();
  const [data, setData] = useState<{ people: Person[]; invitations: Invitation[] }>();
  const [error, setError] = useState<ApiError>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [handing, setHanding] = useState<Person>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const [people, pending] = await Promise.all([
        api<{ users: Person[] }>('/api/users'),
        api<{ invitations: Invitation[] }>('/api/invitations'),
      ]);
      setData({ people: people.users, invitations: pending.invitations });
    } catch (caught) {
      setError(asApiError(caught));
    }
  }, []);
  useEffect(() => {
    if (me.role === 'admin') void load();
  }, [load, me.role]);

  const setDisabled = (person: Person, disabled: boolean) =>
    api(`/api/users/${person.id}`, { method: 'PATCH', body: { disabled } }).then(load);

  const setRole = (person: Person, role: Role) =>
    api(`/api/users/${person.id}`, { method: 'PATCH', body: { role } }).then(load);

  async function enable(person: Person) {
    try {
      await setDisabled(person, false);
    } catch (caught) {
      toast.error(t('admin.people.enableFailed', { name: person.name }), {
        description: asApiError(caught).message,
      });
    }
  }

  const { seats, reload: reloadSeats } = useSeats();
  const header = (actions?: ReactNode) => (
    <PageHeader
      title={t('admin.people')}
      crumbs={[{ label: t('section.admin'), to: '/admin' }]}
      actions={actions}
    />
  );
  if (me.role !== 'admin') {
    return (
      <>
        {header()}
        <EmptyState title={t('admin.people.onlyAdmins')}>{t('admin.people.askAdmin')}</EmptyState>
      </>
    );
  }

  return (
    <>
      {header(<InviteDialog onCreated={load} />)}
      <div className={cn(frame.wide, 'pt-4 pb-24')}>
        {error ? (
          <ApiErrorState title={t('admin.people.loadFailed')} error={error} onRetry={load} />
        ) : !data ? (
          <LoadingState label={t('admin.people.loading')} />
        ) : (
          <>
            <Grid
              headings={[
                t('settings.name'),
                t('auth.field.email'),
                t('admin.people.role'),
                t('admin.people.computer'),
              ]}
              widths={['w-[28%]', '', 'w-36', 'w-52']}
            >
              {data.people.map((person) => (
                <TableRow key={person.id} className={cn(person.disabledAt && 'text-ink-3')}>
                  <TableCell data-lead className="md:hidden">
                    <PersonAvatar
                      id={person.id}
                      name={person.name}
                      className={cn(leadTile, 'rounded-full')}
                    />
                  </TableCell>
                  <TableCell
                    primary
                    className={cn('font-medium', person.disabledAt && 'text-ink-3')}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <PersonAvatar id={person.id} name={person.name} className="max-md:hidden" />
                      <span className="truncate">{person.name}</span>
                      {person.id === me.id && (
                        <span className="font-normal text-ink-3">{t('admin.people.you')}</span>
                      )}
                      {person.disabledAt && (
                        <span className="font-normal text-ink-3">{t('admin.people.disabled')}</span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="text-ink-2 max-md:hidden">{person.email}</TableCell>
                  <TableCell className="text-ink-2">{roleLabel(person.role)}</TableCell>
                  <TableCell>
                    <Computer seats={seats?.filter((seat) => seat.owner.id === person.id) ?? []} />
                  </TableCell>
                  <TableCell data-menu className="py-0 pr-2 text-right">
                    {/* Nobody disables or demotes themselves: the installation keeps an admin. */}
                    {person.id !== me.id && (
                      <RowMenu label={t('common.actionsFor', { what: person.name })}>
                        <M.DropdownMenuItem onSelect={() => setHanding(person)}>
                          {t('admin.people.transfer')}
                        </M.DropdownMenuItem>
                        {person.role === 'member' ? (
                          <M.DropdownMenuItem
                            onSelect={() =>
                              setConfirmation({
                                title: t('admin.people.makeAdminQ', { name: person.name }),
                                description: t('admin.people.makeAdminText', { name: person.name }),
                                action: t('admin.people.makeAdmin'),
                                variant: 'primary',
                                run: () => setRole(person, 'admin'),
                              })
                            }
                          >
                            {t('admin.people.makeAdmin')}
                          </M.DropdownMenuItem>
                        ) : (
                          <M.DropdownMenuItem
                            onSelect={() =>
                              setConfirmation({
                                title: t('admin.people.makeMemberQ', { name: person.name }),
                                description: t('admin.people.makeMemberText', {
                                  name: person.name,
                                }),
                                action: t('admin.people.makeMember'),
                                variant: 'primary',
                                run: () => setRole(person, 'member'),
                              })
                            }
                          >
                            {t('admin.people.makeMember')}
                          </M.DropdownMenuItem>
                        )}
                        {seats?.some(
                          (seat) =>
                            seat.owner.id === person.id &&
                            seat.kind === 'subscription-server' &&
                            seat.status === 'active',
                        ) && (
                          <M.DropdownMenuItem
                            variant="danger"
                            onSelect={() =>
                              setConfirmation({
                                title: t('admin.people.deletePlaceQ', { name: person.name }),
                                description: t('admin.people.deletePlaceText', {
                                  name: person.name,
                                }),
                                action: t('admin.people.deletePlace'),
                                run: () =>
                                  api(`/api/users/${person.id}/place`, { method: 'DELETE' }).then(
                                    reloadSeats,
                                  ),
                              })
                            }
                          >
                            {t('admin.people.deletePlace')}
                          </M.DropdownMenuItem>
                        )}
                        {person.disabledAt ? (
                          <M.DropdownMenuItem onSelect={() => void enable(person)}>
                            {t('admin.people.enable')}
                          </M.DropdownMenuItem>
                        ) : (
                          <M.DropdownMenuItem
                            variant="danger"
                            onSelect={() =>
                              setConfirmation({
                                title: t('admin.people.disableQ', { name: person.name }),
                                description: t('admin.people.disableText', { name: person.name }),
                                action: t('admin.people.disable'),
                                run: () => setDisabled(person, true),
                              })
                            }
                          >
                            {t('admin.people.disable')}
                          </M.DropdownMenuItem>
                        )}
                      </RowMenu>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </Grid>

            <h2 className="mt-10 mb-2 text-ui font-medium text-ink-2 max-md:mx-1">
              {t('admin.people.pending')}
            </h2>
            {data.invitations.length === 0 ? (
              <p className="text-ink-2">{t('admin.people.noPending')}</p>
            ) : (
              <Grid
                headings={[
                  t('admin.people.for'),
                  t('admin.people.invitedBy'),
                  t('admin.people.role'),
                  t('settings.tokens.expires'),
                ]}
                widths={['w-[28%]', '', 'w-36', 'w-52']}
              >
                {data.invitations.map((invitation) => (
                  <TableRow key={invitation.id}>
                    <TableCell data-lead className="md:hidden">
                      <span
                        className={cn(
                          leadTile,
                          'grid place-items-center rounded-full border border-dashed border-line-strong text-ink-3',
                        )}
                      >
                        <Mail aria-hidden="true" className="size-4" />
                      </span>
                    </TableCell>
                    <TableCell primary className="font-medium">
                      <span className="flex min-w-0 items-center gap-2">
                        <Mail
                          aria-hidden="true"
                          className="size-4 shrink-0 text-ink-3 max-md:hidden"
                        />
                        <span className="truncate">
                          {invitation.email ?? t('admin.people.anyone')}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="text-ink-2 max-md:hidden">
                      {invitation.invitedBy}
                    </TableCell>
                    <TableCell className="text-ink-2">{roleLabel(invitation.role)}</TableCell>
                    <TableCell className="text-ink-2">
                      <span className="md:hidden">{t('settings.tokens.expires')} </span>
                      {formatDate(invitation.expiresAt)}
                    </TableCell>
                    <TableCell data-menu className="py-0 pr-2 text-right">
                      <RowMenu
                        label={t('admin.people.inviteActions', {
                          who: invitation.email ?? t('admin.people.anyoneInline'),
                        })}
                      >
                        <M.DropdownMenuItem
                          variant="danger"
                          onSelect={() =>
                            setConfirmation({
                              title: invitation.email
                                ? t('admin.people.revokeForQ', { email: invitation.email })
                                : t('admin.people.revokeLinkQ'),
                              description: t('admin.people.revokeText'),
                              action: t('settings.tokens.revoke'),
                              run: () =>
                                api(`/api/invitations/${invitation.id}`, { method: 'DELETE' }).then(
                                  load,
                                ),
                            })
                          }
                        >
                          {t('settings.tokens.revoke')}
                        </M.DropdownMenuItem>
                      </RowMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </Grid>
            )}
          </>
        )}
      </div>
      <ConfirmDialog confirmation={confirmation} onDone={() => setConfirmation(undefined)} />
      <TransferAgentsDialog
        from={handing}
        people={(data?.people ?? []).filter((person) => !person.disabledAt)}
        onClose={() => setHanding(undefined)}
      />
    </>
  );
}

// Both tables share one grid, so Role sits under Role and the actions line up. A page table
// reaches 12 px into the gutters, so its first column lines up with the title.
/**
 * Whose computer is on: the person's active seats, as the dashboard counts them. Admin,
 * Computers has the machines themselves.
 */
function Computer({ seats }: { seats: Seat[] }) {
  const active = seats.filter((seat) => seat.status === 'active');
  const online = active.filter((seat) => isOnline(seat));
  const busy = online.find((seat) => seat.activeRun);
  if (active.length === 0) return <span className="text-ink-3">{t('admin.notConnected')}</span>;
  return (
    <Link to="/admin/computers" className="relative z-1 hover:underline">
      {busy ? (
        <Status status="running">
          {t('admin.runningAgent', { agent: busy.activeRun?.agentName ?? '' })}
        </Status>
      ) : online.length > 0 ? (
        <Presence online>{t('admin.online')}</Presence>
      ) : (
        <Presence online={false} className="text-ink-3">
          {t('admin.offline')}
        </Presence>
      )}
    </Link>
  );
}

// `widths` is one class per column but the actions. A phone reads the table as a list: the
// name first, the role and the rest quiet under it, the menu where the chevron would be.
function Grid(props: { headings: string[]; widths: string[]; children: ReactNode }) {
  const { headings, widths, children } = props;
  return (
    <Table phoneList className="-mx-3 w-[calc(100%+24px)] table-fixed">
      <colgroup>
        {widths.map((width, i) => (
          <col key={i} className={cn(width, i === 1 && 'max-md:hidden')} />
        ))}
        <col className="w-12" />
      </colgroup>
      <thead>
        <TableRow>
          {headings.map((heading, i) => (
            <TableHead key={heading} className={cn(i === 1 && 'max-md:hidden')}>
              {heading}
            </TableHead>
          ))}
          <TableHead>
            <span className="sr-only">{t('common.actions')}</span>
          </TableHead>
        </TableRow>
      </thead>
      <tbody>{children}</tbody>
    </Table>
  );
}

// The label names the row, so a screen reader says what the menu acts on.
function RowMenu(props: { label: string; children: ReactNode }) {
  return (
    <M.DropdownMenu>
      <M.DropdownMenuTrigger asChild>
        <Button variant="quiet" size="icon-sm" aria-label={props.label}>
          <Ellipsis />
        </Button>
      </M.DropdownMenuTrigger>
      <M.DropdownMenuContent align="end">{props.children}</M.DropdownMenuContent>
    </M.DropdownMenu>
  );
}

/** Asks before an action that cannot be taken back quietly: the question names its object. */
function ConfirmDialog(props: { confirmation?: Confirmation; onDone: () => void }) {
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const close = () => {
    setError(undefined);
    props.onDone();
  };

  async function confirm() {
    setPending(true);
    try {
      await props.confirmation?.run();
      close();
    } catch (caught) {
      setError(asApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <D.Dialog open={props.confirmation !== undefined} onOpenChange={(open) => !open && close()}>
      <D.DialogContent>
        <D.DialogTitle>{props.confirmation?.title}</D.DialogTitle>
        <D.DialogDescription>{props.confirmation?.description}</D.DialogDescription>
        {error && <FormError>{error}</FormError>}
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button variant="quiet">{t('common.cancel')}</Button>
          </D.DialogClose>
          <Button
            variant={props.confirmation?.variant ?? 'danger'}
            disabled={pending}
            onClick={confirm}
          >
            {props.confirmation?.action}
          </Button>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}

/** Creates a single-use link; the link is shown here only, since the server keeps its hash. */
function InviteDialog({ onCreated }: { onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState<Role>('member');
  const [link, setLink] = useState<{ url: string; expiresAt: string }>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'select'>();
  const linkInput = useRef<HTMLInputElement>(null);

  function change(next: boolean) {
    setOpen(next);
    if (next) return;
    setRole('member');
    setLink(undefined);
    setError(undefined);
    setCopied(undefined);
  }

  async function create() {
    setPending(true);
    setError(undefined);
    try {
      setLink(
        await api<{ url: string; expiresAt: string }>('/api/invitations', { body: { role } }),
      );
      onCreated();
    } catch (caught) {
      setError(asApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link?.url ?? '');
      setCopied('yes');
    } catch {
      // No clipboard access, as on a plain-http address: leave the link selected instead.
      if (linkInput.current) selectAll(linkInput.current);
      setCopied('select');
    }
  }
  // The field keeps showing the start of the address, not the end of the token.
  const selectAll = (input: HTMLInputElement) => {
    input.select();
    requestAnimationFrame(() => (input.scrollLeft = 0));
  };

  return (
    <D.Dialog open={open} onOpenChange={change}>
      <D.DialogTrigger asChild>
        <Button variant="primary">{t('admin.invite')}</Button>
      </D.DialogTrigger>
      <D.DialogContent>
        <D.DialogTitle>{t('admin.invite.title')}</D.DialogTitle>
        {link ? (
          <>
            <D.DialogDescription>
              {t('admin.invite.send', {
                date: formatDate(link.expiresAt),
              })}
            </D.DialogDescription>
            <Field
              label={t('admin.invite.link')}
              hint={copied === 'select' ? t('admin.invite.selected') : undefined}
            >
              {(control) => (
                <div className="flex gap-2">
                  {/* The Create link button is gone; focus lands on the link, selected. */}
                  <Input
                    {...control}
                    ref={linkInput}
                    autoFocus
                    readOnly
                    value={link.url}
                    onFocus={(event) => selectAll(event.currentTarget)}
                    className="font-mono text-small"
                  />
                  <Button variant="primary" onClick={copy}>
                    {t(copied === 'yes' ? 'common.copied' : 'admin.invite.copy')}
                  </Button>
                </div>
              )}
            </Field>
            <D.DialogFooter>
              <D.DialogClose asChild>
                <Button>{t('common.done')}</Button>
              </D.DialogClose>
            </D.DialogFooter>
          </>
        ) : (
          <>
            <D.DialogDescription>{t('admin.invite.text')}</D.DialogDescription>
            <Field label={t('admin.people.role')}>
              {(control) => (
                <Select value={role} onValueChange={(value) => setRole(value as Role)}>
                  <SelectTrigger {...control}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="member" description={t('admin.role.memberHint')}>
                      {t('admin.role.member')}
                    </SelectItem>
                    <SelectItem value="admin" description={t('admin.role.adminHint')}>
                      {t('admin.role.admin')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              )}
            </Field>
            {error && <FormError>{error}</FormError>}
            <D.DialogFooter>
              <D.DialogClose asChild>
                <Button variant="quiet">{t('common.cancel')}</Button>
              </D.DialogClose>
              <Button variant="primary" disabled={pending} onClick={create}>
                {t('admin.invite.create')}
              </Button>
            </D.DialogFooter>
          </>
        )}
      </D.DialogContent>
    </D.Dialog>
  );
}
