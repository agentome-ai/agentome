import { Ellipsis } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { type ApiError, api, asApiError, fieldErrors, formatDate } from '../api';
import {
  place,
  type Connection,
  type ProjectAgent,
  type ProjectSummary,
  type ProjectView,
} from '../projects/projects-data';
import { t } from '../i18n';
import { ApiErrorState, useMe } from '../session';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import * as D from '../ui/dialog';
import * as Menu from '../ui/dropdown-menu';
import { Field, FormError, PasswordInput } from '../ui/field';
import { HostLogo, hostName, type Host } from '../ui/host-glyph';
import { Copyable } from '../ui/copyable';
import { Input } from '../ui/input';
import { RadioGroup, RadioTab } from '../ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Table, TableCell, TableHead, TableRow } from '../ui/table';
import { leadTile, Tint } from '../ui/tint';

// The Issues go to choice that names no agent: the project's team takes them.
const TEAM = 'team';

// Connections: where the company's agents reach, and whose account they act as. The token
// itself is never shown — the server does not answer it — so the question this page settles
// is the one a person actually asks: whose name will a pull request carry?

type Webhook = { url: string; secret: string };

export function ConnectionsPage() {
  const me = useMe();
  const [data, setData] = useState<{ connections: Connection[]; projects: ProjectSummary[] }>();
  const [error, setError] = useState<ApiError>();
  const [testing, setTesting] = useState<string>();
  const [syncing, setSyncing] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const [connections, projects] = await Promise.all([
        api<{ connections: Connection[] }>('/api/connections'),
        api<{ projects: ProjectSummary[] }>('/api/projects'),
      ]);
      setData({ connections: connections.connections, projects: projects.projects });
    } catch (caught) {
      setError(asApiError(caught));
    }
  }, []);
  useEffect(() => {
    if (me.role === 'admin') void load();
  }, [load, me.role]);

  async function test(connection: Connection) {
    setTesting(connection.id);
    try {
      await api(`/api/connections/${connection.id}/test`, { method: 'POST' });
      await load();
    } catch (caught) {
      const said = t(
        connection.config.auth === 'oauth' ? 'admin.conn.signInRefused' : 'admin.conn.tokenRefused',
        { place: place(connection) },
      );
      toast.error(said, {
        description: asApiError(caught).message,
      });
    } finally {
      setTesting(undefined);
    }
  }

  async function sync(connection: Connection) {
    setSyncing(connection.id);
    try {
      await api(`/api/connections/${connection.id}/sync`, { method: 'POST' });
    } catch (caught) {
      toast.error(t('admin.conn.syncFailed', { place: place(connection) }), {
        description: asApiError(caught).message,
      });
    } finally {
      await load();
      setSyncing(undefined);
    }
  }

  const header = (actions?: ReactNode) => (
    <PageHeader
      title={t('admin.connections')}
      crumbs={[{ label: t('section.admin'), to: '/admin' }]}
      actions={actions}
    />
  );
  if (me.role !== 'admin') {
    return (
      <>
        {header()}
        <EmptyState title={t('admin.conn.onlyAdmins')}>{t('admin.conn.askAdmin')}</EmptyState>
      </>
    );
  }

  const add = data?.projects.length ? (
    <NewConnectionDialog projects={data.projects} onCreated={load} />
  ) : undefined;
  return (
    <>
      {header(data?.connections.length ? add : undefined)}
      <div className={cn(frame.wide, 'pt-4 pb-24')}>
        {error ? (
          <ApiErrorState title={t('admin.conn.loadFailed')} error={error} onRetry={load} />
        ) : !data ? (
          <LoadingState label={t('admin.conn.loading')} />
        ) : data.projects.length === 0 ? (
          <EmptyState title={t('admin.conn.projectFirst')}>
            {t('admin.conn.projectFirstText')}
          </EmptyState>
        ) : data.connections.length === 0 ? (
          <EmptyState title={t('admin.conn.empty')} action={add}>
            {t('admin.conn.emptyText')}
          </EmptyState>
        ) : (
          <Table phoneList className="-mx-3 w-[calc(100%+24px)] table-fixed">
            <colgroup>
              {/* The project names, an agent's too, are what get cut: they get the room. */}
              <col className="w-[34%]" />
              <col className="max-lg:hidden" />
              <col className="w-56" />
              <col className="w-32 max-xl:hidden" />
              <col className="w-16" />
            </colgroup>
            <thead>
              <TableRow>
                <TableHead>{t('admin.conn.reaches')}</TableHead>
                <TableHead className="max-lg:hidden">{t('admin.conn.project')}</TableHead>
                <TableHead>{t('admin.conn.actsAs')}</TableHead>
                <TableHead className="max-xl:hidden">{t('admin.models.checked')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('common.actions')}</span>
                </TableHead>
              </TableRow>
            </thead>
            <tbody>
              {data.connections.map((connection) => (
                <TableRow key={connection.id}>
                  <TableCell data-lead className="md:hidden">
                    <span className={cn(leadTile, 'grid place-items-center bg-selected')}>
                      <HostLogo host={connection.kind} className="size-4.5" />
                    </span>
                  </TableCell>
                  <TableCell primary className="font-medium">
                    <span className="flex min-w-0 items-center gap-2">
                      <HostLogo host={connection.kind} className="size-4 shrink-0 max-md:hidden" />
                      <span className="truncate">{place(connection)}</span>
                      <span className="sr-only">, {hostName[connection.kind]}</span>
                    </span>
                  </TableCell>
                  {/* A phone says the project and who acts on one line under the place. */}
                  <TableCell className="truncate text-ink-2 max-lg:hidden max-md:block max-md:max-w-full">
                    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                      <Tint id={connection.project.id} kind="project" className="max-md:hidden" />
                      <span className="truncate">
                        {connection.project.name}
                        <span className="text-ink-3">, {whoFor(connection)}</span>
                      </span>
                    </span>
                  </TableCell>
                  <TableCell
                    className={cn(
                      'truncate',
                      connection.accountLogin ? 'text-ink-2' : 'text-ink-3',
                    )}
                  >
                    {testing === connection.id ? (
                      t('auth.checking')
                    ) : connection.accountLogin ? (
                      <>
                        <span className="md:hidden">{t('admin.conn.as')} </span>
                        {connection.accountLogin}
                      </>
                    ) : connection.signIn && !connection.signIn.signedIn ? (
                      t('admin.conn.waitingFor', { name: connection.signIn.user.name })
                    ) : connection.config.auth === 'oauth' ? (
                      t('admin.conn.notSignedIn')
                    ) : (
                      t('admin.conn.notChecked')
                    )}
                  </TableCell>
                  <TableCell className="text-ink-2 max-xl:hidden">
                    {connection.kind === 'jira' ? (
                      <SyncState connection={connection} syncing={syncing === connection.id} />
                    ) : (
                      connection.lastTestedAt && formatDate(connection.lastTestedAt)
                    )}
                  </TableCell>
                  <TableCell data-menu className="py-0 pr-2 text-right">
                    <RowMenu
                      connection={connection}
                      onTest={() => void test(connection)}
                      onSync={() => void sync(connection)}
                      onChanged={load}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    </>
  );
}

/** Who a connection serves, after its project: whom Jira's issues go to, or which agents act. */
function whoFor(connection: Connection): string {
  if (connection.kind === 'jira') {
    return t('admin.conn.issuesToWho', {
      who: connection.agent?.name ?? t('admin.conn.theTeam'),
    });
  }
  return connection.agent
    ? t('admin.conn.onlyAfter', { agent: connection.agent.name })
    : t('admin.conn.everyAgent');
}

/** Jira is polled: the column says when it last was, or that the last poll failed. */
function SyncState({ connection, syncing }: { connection: Connection; syncing: boolean }) {
  if (syncing) return t('admin.conn.syncing');
  // Not a failure: nothing was asked of Jira before its person signs in.
  if (connection.signIn && !connection.signIn.signedIn) return t('admin.conn.waitingSignIn');
  if (connection.syncError) return <span className="text-failed">{t('admin.conn.syncError')}</span>;
  return connection.syncedAt ? formatDate(connection.syncedAt) : t('admin.conn.notSynced');
}

function RowMenu(props: {
  connection: Connection;
  onTest: () => void;
  onSync: () => void;
  onChanged: () => Promise<void>;
}) {
  const { connection } = props;
  const me = useMe();
  const oauth = connection.config.auth === 'oauth';
  const [open, setOpen] = useState<'edit' | 'token' | 'webhook' | 'delete'>();
  const close = () => setOpen(undefined);
  return (
    <>
      <Menu.DropdownMenu>
        <Menu.DropdownMenuTrigger asChild>
          <Button
            variant="quiet"
            size="icon-sm"
            aria-label={t('common.actionsFor', { what: place(connection) })}
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </Menu.DropdownMenuTrigger>
        <Menu.DropdownMenuContent align="end">
          {connection.signIn &&
            !connection.signIn.signedIn &&
            connection.signIn.user.id === me.id && (
              <Menu.DropdownMenuItem
                onSelect={() =>
                  void signInToJira(connection.id).catch((caught: unknown) =>
                    toast.error(t('admin.conn.signInFailed'), {
                      description: asApiError(caught).message,
                    }),
                  )
                }
              >
                {t('admin.conn.signInToJira')}
              </Menu.DropdownMenuItem>
            )}
          <Menu.DropdownMenuItem onSelect={() => setOpen('edit')}>
            {t('admin.conn.edit')}
          </Menu.DropdownMenuItem>
          <Menu.DropdownMenuItem onSelect={props.onTest}>
            {t(oauth ? 'admin.conn.checkSignIn' : 'admin.conn.checkToken')}
          </Menu.DropdownMenuItem>
          {/* Jira is polled: there is nothing to paste into it, and no need to wait for it. */}
          {connection.kind === 'jira' && (
            <Menu.DropdownMenuItem onSelect={props.onSync}>
              {t('admin.conn.syncNow')}
            </Menu.DropdownMenuItem>
          )}
          {connection.kind !== 'jira' && (
            <Menu.DropdownMenuItem onSelect={() => setOpen('webhook')}>
              {t('admin.conn.webhook')}
            </Menu.DropdownMenuItem>
          )}
          <Menu.DropdownMenuItem onSelect={() => setOpen('token')}>
            {t(oauth ? 'admin.conn.replaceSecret' : 'admin.conn.replace')}
          </Menu.DropdownMenuItem>
          <Menu.DropdownMenuItem variant="danger" onSelect={() => setOpen('delete')}>
            {t('admin.deleteConnection')}
          </Menu.DropdownMenuItem>
        </Menu.DropdownMenuContent>
      </Menu.DropdownMenu>
      {open === 'edit' && (
        <EditDialog connection={connection} onClose={close} onSaved={props.onChanged} />
      )}
      {open === 'webhook' && <WebhookDialog connection={connection} onClose={close} />}
      {open === 'token' && (
        <ReplaceTokenDialog connection={connection} onClose={close} onSaved={props.onChanged} />
      )}
      {open === 'delete' && (
        <DeleteDialog connection={connection} onClose={close} onDeleted={props.onChanged} />
      )}
    </>
  );
}

/** What the administrator pastes into the host's webhook settings. */
function WebhookDialog({ connection, onClose }: { connection: Connection; onClose: () => void }) {
  const [webhook, setWebhook] = useState<Webhook>();
  const [error, setError] = useState<ApiError>();
  useEffect(() => {
    let current = true;
    api<Webhook>(`/api/connections/${connection.id}/webhook`).then(
      (answer) => current && setWebhook(answer),
      (caught: unknown) => current && setError(asApiError(caught)),
    );
    return () => {
      current = false;
    };
  }, [connection.id]);

  return (
    <Shell title={t('admin.conn.webhook')} onClose={onClose}>
      <D.DialogDescription>
        {t('admin.conn.webhookText', {
          host: hostName[connection.kind],
          place: place(connection),
        })}
      </D.DialogDescription>
      <div className="grid gap-4 py-4">
        {error ? (
          <FormError>{error.message}</FormError>
        ) : !webhook ? (
          <p className="text-ink-3">{t('common.loadingDots')}</p>
        ) : (
          <>
            <Labelled label="Payload URL">
              <Copyable label={t('admin.conn.copyUrl')} value={webhook.url} />
            </Labelled>
            <Labelled label={t('admin.conn.secret')}>
              <Copyable label={t('admin.conn.copySecret')} value={webhook.secret} />
            </Labelled>
          </>
        )}
      </div>
    </Shell>
  );
}

function ReplaceTokenDialog(props: {
  connection: Connection;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const oauth = props.connection.config.auth === 'oauth';

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(undefined);
    try {
      await api(`/api/connections/${props.connection.id}`, { method: 'PATCH', body: { token } });
      await props.onSaved();
      props.onClose();
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <Shell
      title={t(oauth ? 'admin.conn.replaceSecret' : 'admin.conn.replace')}
      onClose={props.onClose}
      onSubmit={(event) => void save(event)}
      submit={
        <Button type="submit" disabled={pending || token.trim() === ''}>
          {t(oauth ? 'admin.conn.replaceSecretButton' : 'admin.conn.replaceButton')}
        </Button>
      }
    >
      <D.DialogDescription>
        {t(oauth ? 'admin.conn.replaceSecretText' : 'admin.conn.replaceText', {
          place: place(props.connection),
        })}
      </D.DialogDescription>
      <div className="grid gap-4 py-4">
        <Field
          label={
            oauth
              ? t('admin.conn.clientSecret')
              : t('admin.conn.hostToken', { host: hostName[props.connection.kind] })
          }
          error={error?.message}
        >
          {(control) => (
            <PasswordInput
              {...control}
              autoFocus
              value={token}
              autoComplete="off"
              onChange={(event) => setToken(event.target.value)}
            />
          )}
        </Field>
      </div>
    </Shell>
  );
}

function DeleteDialog(props: {
  connection: Connection;
  onClose: () => void;
  onDeleted: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();

  async function remove() {
    setPending(true);
    try {
      await api(`/api/connections/${props.connection.id}`, { method: 'DELETE' });
      await props.onDeleted();
      props.onClose();
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <Shell
      title={t('admin.conn.deleteQ', { place: place(props.connection) })}
      onClose={props.onClose}
      submit={
        <Button variant="danger" disabled={pending} onClick={() => void remove()}>
          {t('admin.deleteConnection')}
        </Button>
      }
    >
      <D.DialogDescription>
        {props.connection.kind === 'jira'
          ? t('admin.conn.deleteJira')
          : props.connection.agent
            ? t('admin.conn.deleteAgent', {
                agent: props.connection.agent.name,
              })
            : t('admin.conn.deleteShared', {
                project: props.connection.project.name,
              })}
      </D.DialogDescription>
      {error && <FormError>{error.message}</FormError>}
    </Shell>
  );
}

/** New connection: a project, a host, where it reaches, and the token. */
function NewConnectionDialog(props: {
  projects: ProjectSummary[];
  onCreated: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Host>('github');
  const [projectId, setProjectId] = useState(props.projects[0]?.id ?? '');
  // Empty: the project's shared token, for every agent on it.
  const [agentId, setAgentId] = useState('');
  const [members, setMembers] = useState<ProjectAgent[]>([]);
  const [hasTeam, setHasTeam] = useState(false);
  useEffect(() => {
    setAgentId('');
    setMembers([]);
    setHasTeam(false);
    if (!projectId) return;
    let current = true;
    api<ProjectView>(`/api/projects/${projectId}`).then(
      (view) => {
        if (!current) return;
        setMembers(view.agents);
        setHasTeam(Boolean(view.team));
      },
      () => current && setMembers([]),
    );
    return () => {
      current = false;
    };
  }, [projectId]);
  const [where, setWhere] = useState(NOWHERE);
  const [token, setToken] = useState('');
  const [created, setCreated] = useState<Connection>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const fields = error ? fieldErrors(error) : {};

  const jira = kind === 'jira';
  // A project's issues go to its team: an agent left on the project from a team it had before,
  // or one assigned by hand, is not offered. A token may still be any agent's of the project.
  const listed = jira && hasTeam ? members.filter((agent) => agent.inTeam) : members;
  // A pick the list no longer offers, after the host changed, is no pick.
  const chosen =
    (jira && agentId === TEAM) || listed.some((agent) => agent.id === agentId) ? agentId : '';
  const ready =
    projectId !== '' && token.trim() !== '' && (!jira || chosen !== '') && filled(kind, where);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(undefined);
    const config = configOf(kind, where);
    try {
      // "team": the project's team takes the issues, so the connection names no agent.
      const named = chosen && chosen !== TEAM ? { agentId: chosen } : {};
      const body = { projectId, config, token, ...named };
      const made = await api<Connection>('/api/connections', { method: 'POST', body });
      await props.onCreated();
      // With OAuth nothing works until its person signs in: say so before closing.
      if (made.signIn) setCreated(made);
      else setOpen(false);
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <D.Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setCreated(undefined);
          setKind('github');
          setWhere(NOWHERE);
          setAgentId('');
          setToken('');
          setError(undefined);
        }
      }}
    >
      <D.DialogTrigger asChild>
        <Button size="sm">{t('admin.models.new')}</Button>
      </D.DialogTrigger>
      <D.DialogContent>
        {created?.signIn ? (
          <SignInNext connection={created} signIn={created.signIn} />
        ) : (
          <form onSubmit={(event) => void create(event)} noValidate>
            <D.DialogTitle>{t('admin.models.new')}</D.DialogTitle>
            <D.DialogDescription>
              {t(
                jira && oauthOf(where)
                  ? 'admin.conn.newJiraOauth'
                  : jira
                    ? 'admin.conn.newJira'
                    : 'admin.conn.newCode',
              )}
            </D.DialogDescription>
            <div className="grid gap-4 py-4">
              <fieldset className="grid gap-1.5">
                <legend className="mb-1.5 font-medium">{t('admin.conn.connectTo')}</legend>
                {/* The chosen system's mark takes its colour; the others wait in grey. */}
                <RadioGroup
                  value={kind}
                  onValueChange={(next) => setKind(next as Host)}
                  className="grid grid-cols-3 gap-2"
                >
                  {(['github', 'gitlab', 'jira'] as const).map((host) => (
                    <RadioTab key={host} value={host} aria-label={hostName[host]}>
                      <HostLogo
                        host={host}
                        className="size-4 shrink-0 grayscale group-data-[state=checked]:grayscale-0 group-data-[state=unchecked]:opacity-60"
                      />
                      {hostName[host]}
                    </RadioTab>
                  ))}
                </RadioGroup>
              </fieldset>

              <Field label={t('admin.conn.project')}>
                {(control) => (
                  <Select value={projectId} onValueChange={setProjectId}>
                    <SelectTrigger {...control}>
                      <SelectValue placeholder={t('admin.conn.pickProject')} />
                    </SelectTrigger>
                    <SelectContent>
                      {props.projects.map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          {project.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>

              <Field
                label={t(jira ? 'admin.conn.issuesTo' : 'admin.people.for')}
                hint={t(jira ? 'admin.conn.issuesToHint' : 'admin.conn.forHint')}
              >
                {(control) => (
                  <Select
                    value={chosen || (jira ? '' : 'every')}
                    onValueChange={(next) => setAgentId(next === 'every' ? '' : next)}
                  >
                    <SelectTrigger {...control}>
                      <SelectValue placeholder={t('admin.conn.pickAgent')} />
                    </SelectTrigger>
                    <SelectContent>
                      {!jira && (
                        <SelectItem value="every">{t('admin.conn.everyAgentOf')}</SelectItem>
                      )}
                      {jira && <SelectItem value={TEAM}>{t('admin.conn.team')}</SelectItem>}
                      {listed.map((agent) => (
                        <SelectItem key={agent.id} value={agent.id}>
                          {jira ? agent.name : t('admin.conn.only', { agent: agent.name })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </Field>

              <WhereFields kind={kind} where={where} onChange={setWhere} errors={fields} />

              <Field
                label={t(jira && oauthOf(where) ? 'admin.conn.clientSecret' : 'admin.conn.token')}
                hint={t(
                  kind === 'github'
                    ? 'admin.conn.tokenGithub'
                    : jira && oauthOf(where)
                      ? 'admin.conn.secretHint'
                      : jira
                        ? 'admin.conn.tokenJira'
                        : 'admin.conn.tokenGitlab',
                )}
                error={fields.token}
              >
                {(control) => (
                  <PasswordInput
                    {...control}
                    value={token}
                    autoComplete="off"
                    onChange={(event) => setToken(event.target.value)}
                  />
                )}
              </Field>
              {error && Object.keys(fields).length === 0 && <FormError>{error.message}</FormError>}
            </div>
            <D.DialogFooter>
              <D.DialogClose asChild>
                <Button type="button" variant="secondary">
                  {t('common.cancel')}
                </Button>
              </D.DialogClose>
              <Button type="submit" disabled={pending || !ready}>
                {t('admin.connect')}
              </Button>
            </D.DialogFooter>
          </form>
        )}
      </D.DialogContent>
    </D.Dialog>
  );
}

type SignIn = NonNullable<Connection['signIn']>;

/** Opens Jira's sign-in for a connection that acts as the person; back on Jira accounts. */
async function signInToJira(connectionId: string) {
  const { url } = await api<{ url: string }>(`/api/connections/${connectionId}/sign-in`, {
    method: 'POST',
  });
  window.location.assign(url);
}

/**
 * After an OAuth connection is made: it does nothing until the owner of its agent signs in.
 * The admin who is that owner goes to Jira from here; anyone else learns whom to ask.
 */
function SignInNext({ connection, signIn }: { connection: Connection; signIn: SignIn }) {
  const me = useMe();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const mine = signIn.user.id === me.id;
  async function go() {
    setPending(true);
    setError(undefined);
    try {
      await signInToJira(connection.id);
    } catch (caught) {
      setError(asApiError(caught).message);
      setPending(false);
    }
  }
  return (
    <>
      <D.DialogTitle>{t('admin.conn.signInToJira')}</D.DialogTitle>
      <D.DialogDescription>
        {mine
          ? t('admin.conn.signInMine', { place: place(connection) })
          : t('admin.conn.signInTheirs', { place: place(connection), name: signIn.user.name })}
      </D.DialogDescription>
      {error && <FormError>{error}</FormError>}
      <D.DialogFooter>
        <D.DialogClose asChild>
          <Button type="button" variant="secondary">
            {t(mine ? 'admin.conn.later' : 'common.done')}
          </Button>
        </D.DialogClose>
        {mine && (
          <Button disabled={pending} onClick={() => void go()}>
            {t(pending ? 'admin.conn.openingJira' : 'admin.conn.signInToJira')}
          </Button>
        )}
      </D.DialogFooter>
    </>
  );
}

// What a run moves a Jira issue to, by name: the defaults of Jira's own workflows.
const STATUSES = { inProgress: 'In Progress', inReview: 'In Review', done: 'Done' };
const STATUS_LABELS = [
  ['inProgress', 'admin.conn.onStart'],
  ['inReview', 'admin.conn.onReview'],
  ['done', 'admin.conn.onMerge'],
] as const;

/** Where a connection reaches, as typed: every host's fields, so that switching hosts keeps them. */
type Where = typeof NOWHERE;
const NOWHERE = {
  owner: '',
  baseUrl: '',
  group: '',
  projectKey: '',
  jql: '',
  ...STATUSES,
  // Jira's sign-in: a personal access token, or each agent owner's OAuth through a link.
  auth: 'token',
  clientId: '',
};

/**
 * Where Jira sends the browser back from a sign-in, for its application link: the server's
 * word, since its return address may be another than the one this page is open on.
 */
function useJiraCallback(on: boolean) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!on || url) return;
    api<{ url: string }>('/api/connections/jira/redirect-url').then(
      (answer) => setUrl(answer.url),
      () => setUrl(undefined),
    );
  }, [on, url]);
  return url;
}

const oauthOf = (where: Pick<Where, 'auth'>) => where.auth === 'oauth';

/** A connection's place back in the fields: its config as the server answers it. */
const whereOf = (connection: Connection): Where => ({ ...NOWHERE, ...connection.config });

const filled = (kind: Host, where: Where) =>
  kind === 'github'
    ? where.owner.trim() !== ''
    : kind === 'jira'
      ? where.baseUrl.trim() !== '' &&
        where.projectKey.trim() !== '' &&
        (!oauthOf(where) || where.clientId.trim() !== '') &&
        STATUS_LABELS.every(([key]) => where[key].trim() !== '')
      : where.baseUrl.trim() !== '' && where.group.trim() !== '';

/** The config the server takes for a host, from the fields; Jira keeps a time zone it had. */
function configOf(kind: Host, where: Where, kept: Record<string, string> = {}) {
  if (kind === 'github') return { kind, owner: where.owner };
  if (kind === 'gitlab') return { kind, baseUrl: where.baseUrl, group: where.group };
  const { baseUrl, projectKey, jql, inProgress, inReview, done, auth } = where;
  const timeZone = kept.timeZone ? { timeZone: kept.timeZone } : {};
  const client = oauthOf(where) ? { clientId: where.clientId } : {};
  const fields = { baseUrl, projectKey, jql, inProgress, inReview, done, auth };
  return { kind, ...fields, ...client, ...timeZone };
}

/** The fields of where a connection reaches: GitHub's owner, a GitLab group, a Jira project. */
function WhereFields(props: {
  kind: Host;
  where: Where;
  onChange: (where: Where) => void;
  errors: Record<string, string | undefined>;
}) {
  const { where, errors } = props;
  const set = (key: keyof Where, value: string) => props.onChange({ ...where, [key]: value });
  const callback = useJiraCallback(props.kind === 'jira' && oauthOf(where));
  return props.kind === 'jira' ? (
    <>
      <Field
        label={t('admin.conn.jiraAddress')}
        hint={t('admin.conn.jiraHint')}
        error={errors.baseUrl}
      >
        {(control) => (
          <Input
            {...control}
            value={where.baseUrl}
            placeholder="https://jira.acme.com"
            onChange={(event) => set('baseUrl', event.target.value)}
          />
        )}
      </Field>
      <div className="grid grid-cols-[8rem_1fr] gap-3 max-md:grid-cols-1">
        <Field label={t('admin.conn.projectKey')} error={errors.projectKey}>
          {(control) => (
            <Input
              {...control}
              className="font-mono uppercase"
              value={where.projectKey}
              placeholder="PAY"
              spellCheck={false}
              autoCapitalize="characters"
              autoComplete="off"
              onChange={(event) => set('projectKey', event.target.value)}
            />
          )}
        </Field>
        <Field label={t('admin.conn.filter')} hint={t('admin.conn.filterHint')} error={errors.jql}>
          {(control) => (
            <Input
              {...control}
              className="font-mono"
              value={where.jql}
              placeholder="labels = ai-team"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => set('jql', event.target.value)}
            />
          )}
        </Field>
      </div>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 font-medium">{t('admin.conn.moveTo')}</legend>
        <div className="grid grid-cols-3 gap-3 max-md:grid-cols-1">
          {STATUS_LABELS.map(([key, label]) => (
            <Field key={key} label={t(label)} error={errors[key]}>
              {(control) => (
                <Input
                  {...control}
                  value={where[key]}
                  onChange={(event) => set(key, event.target.value)}
                />
              )}
            </Field>
          ))}
        </div>
        <p className="text-small text-ink-3">{t('admin.conn.statusNames')}</p>
      </fieldset>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 font-medium">{t('admin.conn.signInWith')}</legend>
        <RadioGroup
          value={where.auth}
          onValueChange={(next) => set('auth', next)}
          className="grid grid-cols-2 gap-2"
        >
          <RadioTab value="token">{t('admin.conn.pat')}</RadioTab>
          <RadioTab value="oauth">OAuth 2.0</RadioTab>
        </RadioGroup>
      </fieldset>
      {oauthOf(where) && (
        <>
          <Labelled label={t('admin.conn.redirectUrl')}>
            {callback ? (
              <Copyable label={t('admin.conn.copyRedirect')} value={callback} />
            ) : (
              <p className="text-ink-3">{t('common.loadingDots')}</p>
            )}
            <p className="text-small text-ink-3">
              {callback?.startsWith('http:') ? `${t('admin.conn.httpsOnly')} ` : ''}
              {t('admin.conn.linkSteps')}
            </p>
          </Labelled>
          <Field label={t('admin.conn.clientId')} error={errors.clientId}>
            {(control) => (
              <Input
                {...control}
                className="font-mono"
                value={where.clientId}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => set('clientId', event.target.value)}
              />
            )}
          </Field>
        </>
      )}
    </>
  ) : props.kind === 'github' ? (
    <Field label={t('admin.conn.owner')} hint={t('admin.conn.ownerHint')} error={errors.owner}>
      {(control) => (
        <Input
          {...control}
          value={where.owner}
          placeholder="acme"
          onChange={(event) => set('owner', event.target.value)}
        />
      )}
    </Field>
  ) : (
    <>
      <Field label={t('admin.conn.gitlabAddress')} error={errors.baseUrl}>
        {(control) => (
          <Input
            {...control}
            value={where.baseUrl}
            placeholder="https://gitlab.acme.com"
            onChange={(event) => set('baseUrl', event.target.value)}
          />
        )}
      </Field>
      <Field label={t('admin.conn.group')} hint={t('admin.conn.groupHint')} error={errors.group}>
        {(control) => (
          <Input
            {...control}
            value={where.group}
            placeholder="acme/platform"
            onChange={(event) => set('group', event.target.value)}
          />
        )}
      </Field>
    </>
  );
}

/**
 * Edit connection: where it reaches, for a group typed wrong or moved. The project, the agent and
 * the token stay; a new address takes the token again, as the server sends a saved one only where
 * it was entered for.
 */
function EditDialog(props: {
  connection: Connection;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { connection } = props;
  const before = whereOf(connection);
  const [where, setWhere] = useState(before);
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const fields = error ? fieldErrors(error) : {};
  const relinked =
    connection.kind === 'jira' &&
    (where.auth !== before.auth || (oauthOf(where) && where.clientId.trim() !== before.clientId));
  const moved =
    relinked || (connection.kind !== 'github' && where.baseUrl.trim() !== before.baseUrl.trim());
  const changed = (Object.keys(NOWHERE) as (keyof Where)[]).some(
    (key) => where[key] !== before[key],
  );
  const ready = changed && filled(connection.kind, where) && (!moved || token.trim() !== '');

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(undefined);
    try {
      const config = configOf(connection.kind, where, connection.config);
      await api(`/api/connections/${connection.id}`, {
        method: 'PATCH',
        body: { config, ...(moved ? { token } : {}) },
      });
      await props.onSaved();
      props.onClose();
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <Shell
      title={t('admin.conn.edit')}
      onClose={props.onClose}
      onSubmit={(event) => void save(event)}
      submit={
        <Button type="submit" disabled={pending || !ready}>
          {t('settings.saveChanges')}
        </Button>
      }
    >
      <D.DialogDescription>
        {connection.project.name}, {whoFor(connection)}.{' '}
        {t(connection.config.auth === 'oauth' ? 'admin.conn.secretStays' : 'admin.conn.tokenStays')}
      </D.DialogDescription>
      <div className="grid gap-4 py-4">
        <WhereFields kind={connection.kind} where={where} onChange={setWhere} errors={fields} />
        {moved && (
          <Field
            label={t(oauthOf(where) ? 'admin.conn.clientSecret' : 'admin.conn.token')}
            hint={
              relinked || oauthOf(where)
                ? t(oauthOf(where) ? 'admin.conn.newSecretHint' : 'admin.conn.patHint')
                : t('admin.conn.newAddressToken', { address: before.baseUrl })
            }
            error={fields.token}
          >
            {(control) => (
              <PasswordInput
                {...control}
                value={token}
                autoComplete="off"
                onChange={(event) => setToken(event.target.value)}
              />
            )}
          </Field>
        )}
        {error && Object.keys(fields).length === 0 && <FormError>{error.message}</FormError>}
      </div>
    </Shell>
  );
}

const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid gap-1.5">
    <p className="font-medium">{label}</p>
    {children}
  </div>
);

/** A dialog that is open because a row's menu opened it: it closes to nothing. */
function Shell(props: {
  title: string;
  children: ReactNode;
  submit?: ReactNode;
  onClose: () => void;
  onSubmit?: (event: React.FormEvent) => void;
}) {
  const body = (
    <>
      <D.DialogTitle>{props.title}</D.DialogTitle>
      {props.children}
      <D.DialogFooter>
        <D.DialogClose asChild>
          <Button type="button" variant="secondary">
            {t(props.submit ? 'common.cancel' : 'common.done')}
          </Button>
        </D.DialogClose>
        {props.submit}
      </D.DialogFooter>
    </>
  );
  return (
    <D.Dialog open onOpenChange={(next) => !next && props.onClose()}>
      <D.DialogContent>
        {props.onSubmit ? (
          <form onSubmit={props.onSubmit} noValidate>
            {body}
          </form>
        ) : (
          body
        )}
      </D.DialogContent>
    </D.Dialog>
  );
}
