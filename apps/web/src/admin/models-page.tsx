import { Ellipsis, KeyRound, Link2, Plus, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { type ApiError, api, asApiError, fieldErrors, formatDate } from '../api';
import { ApiErrorState, useMe } from '../session';
import { type Key, t } from '../i18n';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import * as D from '../ui/dialog';
import * as M from '../ui/dropdown-menu';
import { FormError } from '../ui/field';
import { Select, SelectChip, SelectContent, SelectItem } from '../ui/select';
import { Table, TableCell, TableHead, TableRow } from '../ui/table';
import { leadTile } from '../ui/tint';
import { byVendor } from './model-vendors';

// Admin → Models: where agents that work on the server take their models from —
// Anthropic or OpenAI by an API key, or a gateway such as LiteLLM or OpenRouter — as in Open WebUI. The key is
// pasted here and never shown again; a connection is kept once its key lists its models.

type Kind = 'anthropic' | 'openai' | 'gateway';
type Engine = 'claude-code' | 'codex';
type ModelConnection = {
  id: string;
  name: string;
  kind: Kind;
  baseUrl: string;
  /** `engines` is absent from an older server: a gateway's models then run on either engine. */
  models: { id: string; engine: Engine; engines?: Engine[] }[];
  checkedAt: string | null;
  createdAt: string;
};

const KINDS: Record<Kind, { label: string; letters: string; url?: string; note: Key }> = {
  anthropic: {
    label: 'Anthropic',
    letters: 'AN',
    url: 'https://api.anthropic.com',
    note: 'admin.models.anthropic',
  },
  openai: {
    label: 'OpenAI',
    letters: 'OA',
    url: 'https://api.openai.com',
    note: 'admin.models.openai',
  },
  gateway: {
    label: 'Gateway',
    letters: 'GW',
    note: 'admin.models.gatewayNote',
  },
};
// Anthropic and OpenAI are names; a gateway is a word.
const kindLabel = (kind: Kind) =>
  kind === 'gateway' ? t('admin.models.gateway') : KINDS[kind].label;
/** OpenRouter's address in front of /v1: Claude Code and Codex both reach it there. */
const OPENROUTER = 'https://openrouter.ai/api';
const ENGINES: Record<Engine, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

const host = (url: string) => new URL(url).host;
const counted = (n: number) => t('admin.models.count', { count: n });

function KindMark({ kind, className }: { kind: Kind; className?: string }) {
  return (
    <span
      title={kindLabel(kind)}
      className={cn(
        'inline-grid h-4 min-w-5 shrink-0 place-items-center rounded-[3px] bg-desk px-[3px] text-[9.5px] leading-none font-semibold text-ink-2',
        className,
      )}
    >
      <span aria-hidden="true">{KINDS[kind].letters}</span>
      <span className="sr-only">{kindLabel(kind)}</span>
    </span>
  );
}

export function ModelsPage() {
  const me = useMe();
  const [connections, setConnections] = useState<ModelConnection[]>();
  const [error, setError] = useState<ApiError>();
  const [editing, setEditing] = useState<ModelConnection | 'new'>();
  const [showing, setShowing] = useState<ModelConnection>();
  const [deleting, setDeleting] = useState<ModelConnection>();
  const [checking, setChecking] = useState<string>();
  const [rowError, setRowError] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const data = await api<{ connections: ModelConnection[] }>('/api/model-connections');
      setConnections(data.connections);
    } catch (caught) {
      setError(asApiError(caught));
    }
  }, []);
  useEffect(() => {
    if (me.role === 'admin') void load();
  }, [load, me.role]);

  async function check(connection: ModelConnection) {
    setChecking(connection.id);
    setRowError(undefined);
    try {
      const fresh = await api<ModelConnection>(`/api/model-connections/${connection.id}/check`, {
        body: {},
      });
      setConnections((was) => was?.map((c) => (c.id === fresh.id ? fresh : c)));
    } catch (caught) {
      setRowError(`${connection.name}: ${asApiError(caught).message}`);
    } finally {
      setChecking(undefined);
    }
  }

  const add = (
    <Button variant="primary" onClick={() => setEditing('new')}>
      <Plus aria-hidden="true" className="size-3.5" />
      {t('admin.models.new')}
    </Button>
  );
  const header = (actions?: ReactNode) => (
    <PageHeader
      title={t('admin.models')}
      crumbs={[{ label: t('section.admin'), to: '/admin' }]}
      actions={actions}
    />
  );
  if (me.role !== 'admin') {
    return (
      <>
        {header()}
        <EmptyState title={t('admin.models.onlyAdmins')}>{t('admin.models.askAdmin')}</EmptyState>
      </>
    );
  }

  return (
    <>
      {header(connections?.length ? add : undefined)}
      <div className={cn('pt-4 pb-24', frame.wide)}>
        <p className="mb-4 max-w-[72ch] text-read text-ink-2">{t('admin.models.intro')}</p>
        {error ? (
          <ApiErrorState title={t('admin.models.loadFailed')} error={error} onRetry={load} />
        ) : !connections ? (
          <LoadingState label={t('admin.models.loading')} />
        ) : connections.length === 0 ? (
          <EmptyState title={t('admin.models.empty')} action={add}>
            {t('admin.models.emptyText')}
          </EmptyState>
        ) : (
          <>
            {rowError && <p className="mb-3 text-small text-failed">{rowError}</p>}
            <Table phoneList className="-mx-3 w-[calc(100%+24px)] table-fixed">
              <colgroup>
                <col className="w-[32%]" />
                <col className="max-lg:hidden" />
                <col className="w-80" />
                <col className="w-32 max-xl:hidden" />
                <col className="w-12" />
              </colgroup>
              <thead>
                <TableRow>
                  <TableHead>{t('settings.name')}</TableHead>
                  <TableHead className="max-lg:hidden">{t('admin.address')}</TableHead>
                  <TableHead>{t('admin.models')}</TableHead>
                  <TableHead className="max-xl:hidden">{t('admin.models.checked')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('common.actions')}</span>
                  </TableHead>
                </TableRow>
              </thead>
              <tbody>
                {connections.map((connection) => (
                  <TableRow key={connection.id} className="relative hover:bg-hover">
                    <TableCell data-lead className="md:hidden">
                      <span className={cn(leadTile, 'grid place-items-center bg-selected')}>
                        <KindMark kind={connection.kind} className="bg-transparent" />
                      </span>
                    </TableCell>
                    <TableCell primary className="font-medium">
                      {/* The name opens the models; its ::after covers the row. */}
                      <button
                        type="button"
                        onClick={() => setShowing(connection)}
                        aria-label={`${connection.name}, ${kindLabel(connection.kind)}`}
                        className="flex w-full min-w-0 items-center gap-2 text-left after:absolute after:inset-0"
                      >
                        <KindMark kind={connection.kind} className="max-md:hidden" />
                        <span className="truncate">{connection.name}</span>
                      </button>
                    </TableCell>
                    <TableCell className="truncate text-ink-2 max-lg:hidden">
                      {host(connection.baseUrl)}
                    </TableCell>
                    <TableCell className="text-ink-2">
                      {checking === connection.id ? (
                        t('auth.checking')
                      ) : (
                        <ModelCount connection={connection} />
                      )}
                    </TableCell>
                    <TableCell className="text-ink-2 max-xl:hidden">
                      {connection.checkedAt && formatDate(connection.checkedAt)}
                    </TableCell>
                    <TableCell data-menu className="relative z-1 py-0 pr-2 text-right">
                      <M.DropdownMenu>
                        <M.DropdownMenuTrigger asChild>
                          <Button
                            variant="quiet"
                            size="icon-sm"
                            aria-label={t('common.actionsFor', { what: connection.name })}
                          >
                            <Ellipsis />
                          </Button>
                        </M.DropdownMenuTrigger>
                        <M.DropdownMenuContent align="end">
                          <M.DropdownMenuItem onSelect={() => setShowing(connection)}>
                            {t('admin.models')}
                          </M.DropdownMenuItem>
                          <M.DropdownMenuItem onSelect={() => void check(connection)}>
                            {t('admin.checkNow')}
                          </M.DropdownMenuItem>
                          <M.DropdownMenuItem onSelect={() => setEditing(connection)}>
                            {t('common.edit')}
                          </M.DropdownMenuItem>
                          <M.DropdownMenuSeparator />
                          <M.DropdownMenuItem
                            variant="danger"
                            onSelect={() => setDeleting(connection)}
                          >
                            {t('common.delete')}
                          </M.DropdownMenuItem>
                        </M.DropdownMenuContent>
                      </M.DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </tbody>
            </Table>
          </>
        )}
      </div>
      <ConnectionDialog
        editing={editing}
        onClose={() => setEditing(undefined)}
        onSaved={(saved) =>
          setConnections((was) =>
            was?.some((c) => c.id === saved.id)
              ? was.map((c) => (c.id === saved.id ? saved : c))
              : [...(was ?? []), saved].sort((a, b) => a.name.localeCompare(b.name)),
          )
        }
      />
      <ModelsDialog connection={showing} onClose={() => setShowing(undefined)} />
      <DeleteDialog
        connection={deleting}
        onClose={() => setDeleting(undefined)}
        onDeleted={(id) => setConnections((was) => was?.filter((c) => c.id !== id))}
      />
    </>
  );
}

/** Claude and GPT are names; the rest is a word in the person's language. */
const vendorName = (vendor: string) =>
  vendor === 'Other' ? t('admin.models.otherVendor') : vendor;

/** The engines that run a connection's model: either engine runs any model of a gateway. */
function enginesOf(connection: ModelConnection, model: ModelConnection['models'][number]) {
  if (model.engines) return model.engines;
  return connection.kind === 'gateway' ? (['claude-code', 'codex'] as Engine[]) : [model.engine];
}

/** Which engines run a connection's models, in words: "Claude Code and Codex", "Codex". */
function enginesLabel(connection: ModelConnection) {
  const engines = (['claude-code', 'codex'] as const).filter((engine) =>
    connection.models.some((model) => enginesOf(connection, model).includes(engine)),
  );
  return engines.map((engine) => ENGINES[engine]).join(t('admin.models.and'));
}

/** "12 models", and on a wide screen whose they are: "2 Claude, 3 GPT, 7 other". */
function ModelCount({ connection }: { connection: ModelConnection }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span>{counted(connection.models.length)}</span>
      <span className="truncate text-ink-3 max-md:hidden">
        {byVendor(connection.models)
          .map(({ vendor, models }) =>
            vendor === 'Other'
              ? t('admin.models.other', { count: models.length })
              : `${models.length} ${vendor}`,
          )
          .join(', ')}
      </span>
    </span>
  );
}

/**
 * A connection's models by vendor, as its last check read them. Whose a model is says nothing
 * of the engine: the line above the lists says which engines run them.
 */
function ModelsDialog(props: { connection?: ModelConnection; onClose: () => void }) {
  const connection = props.connection;
  return (
    <D.Dialog open={connection !== undefined} onOpenChange={(open) => !open && props.onClose()}>
      <D.DialogContent>
        <D.DialogTitle>{connection?.name}</D.DialogTitle>
        <D.DialogDescription>
          {connection &&
            (connection.checkedAt
              ? t('admin.models.atChecked', {
                  models: counted(connection.models.length),
                  host: host(connection.baseUrl),
                  date: formatDate(connection.checkedAt),
                })
              : t('admin.models.at', {
                  models: counted(connection.models.length),
                  host: host(connection.baseUrl),
                })) +
              (connection.models.length > 0
                ? ` ${t(connection.kind === 'gateway' ? 'admin.models.runAny' : 'admin.models.runs', { engines: enginesLabel(connection) })}`
                : '')}
        </D.DialogDescription>
        {connection &&
          byVendor(connection.models).map(({ vendor, models }) => (
            <section key={vendor} aria-label={vendorName(vendor)}>
              <h3 className="mb-1.5 text-small text-ink-3">{vendorName(vendor)}</h3>
              <ul className="max-h-60 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                {models.map((model) => (
                  <li key={model.id} className="truncate px-3 py-1.5 font-mono text-small">
                    {model.id}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button>{t('common.close')}</Button>
          </D.DialogClose>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}

/** New connection and Edit, as a composer: the name large, the kind as a chip, address and key. */
function ConnectionDialog(props: {
  editing?: ModelConnection | 'new';
  onClose: () => void;
  onSaved: (connection: ModelConnection) => void;
}) {
  return (
    <D.Dialog open={props.editing !== undefined} onOpenChange={(open) => !open && props.onClose()}>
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
        {props.editing !== undefined && (
          <ConnectionForm
            editing={props.editing === 'new' ? undefined : props.editing}
            onSaved={(saved) => {
              props.onSaved(saved);
              props.onClose();
            }}
          />
        )}
      </D.DialogContent>
    </D.Dialog>
  );
}

function ConnectionForm(props: {
  editing?: ModelConnection;
  onSaved: (c: ModelConnection) => void;
}) {
  const was = props.editing;
  const [name, setName] = useState(was?.name ?? '');
  const [kind, setKind] = useState<Kind>(was?.kind ?? 'gateway');
  const [baseUrl, setBaseUrl] = useState(was?.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const form = useRef<HTMLFormElement>(null);
  // What Connect found missing: said under the form and marked on its fields, until filled.
  const [missing, setMissing] = useState<Partial<Record<'name' | 'baseUrl' | 'key', string>>>({});
  const absent = {
    ...(name.trim() === '' && { name: t('admin.models.missingName') }),
    ...(kind === 'gateway' &&
      baseUrl.trim() === '' && { baseUrl: t('admin.models.missingAddress') }),
    ...(!was && key.trim() === '' && { key: t('admin.models.missingKey') }),
  };
  const fields: Record<string, string> = {
    ...Object.fromEntries(Object.entries(missing).filter(([field]) => field in absent)),
    ...(error ? fieldErrors(error) : {}),
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    // Connect stays pressable: an empty field is marked and said, the first one focused.
    const first = Object.keys(absent)[0];
    if (first) {
      setMissing(absent);
      form.current?.querySelector<HTMLInputElement>(`[data-field="${first}"]`)?.focus();
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      const address = baseUrl.trim() || undefined;
      const saved = was
        ? await api<ModelConnection>(`/api/model-connections/${was.id}`, {
            method: 'PATCH',
            body: {
              ...(name.trim() !== was.name && { name: name.trim() }),
              ...(address && address !== was.baseUrl && { baseUrl: address }),
              ...(key.trim() && { key: key.trim() }),
            },
          })
        : await api<ModelConnection>('/api/model-connections', {
            body: {
              name: name.trim(),
              kind,
              key: key.trim(),
              ...(address && { baseUrl: address }),
            },
          });
      props.onSaved(saved);
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  const title = t(was ? 'admin.models.editTitle' : 'admin.models.newTitle');
  return (
    <form
      ref={form}
      onSubmit={(event) => void save(event)}
      noValidate
      className="flex flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        form.current?.requestSubmit();
      }}
    >
      <div className="flex items-center gap-2 pt-3 pr-3 pl-5 max-md:grid max-md:grid-cols-[1fr_auto_1fr] max-md:border-b max-md:border-line max-md:px-2 max-md:py-2">
        <D.DialogClose asChild>
          <Button variant="quiet" type="button" className="justify-self-start md:hidden">
            {t('common.cancel')}
          </Button>
        </D.DialogClose>
        <D.DialogTitle className="text-ui text-ink-2 max-md:text-section max-md:text-ink">
          {title}
        </D.DialogTitle>
        <D.DialogDescription className="sr-only">
          {t('admin.models.description')}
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
      <div className="grid gap-1.5 px-5 pt-3 max-md:px-4 max-md:pt-4">
        <input
          data-field="name"
          aria-label={t('settings.name')}
          aria-invalid={fields.name ? true : undefined}
          placeholder={t('admin.models.name')}
          maxLength={100}
          value={name}
          className="bg-transparent text-title text-ink outline-none placeholder:text-ink-3 aria-invalid:placeholder:text-failed"
          onChange={(event) => setName(event.target.value)}
        />
        <p className="text-read text-ink-3">{t(KINDS[kind].note)}.</p>
      </div>
      <div className="grid gap-3 px-5 pt-4 pb-4 max-md:px-4">
        <div role="group" aria-label={t('admin.models.about')} className="flex flex-wrap gap-1.5">
          <Select value={kind} onValueChange={(value) => setKind(value as Kind)} disabled={!!was}>
            <SelectChip aria-label={`${t('admin.models.kind')}: ${kindLabel(kind)}`}>
              <KindMark kind={kind} />
              <span className="truncate">{kindLabel(kind)}</span>
            </SelectChip>
            <SelectContent>
              {(Object.keys(KINDS) as Kind[]).map((value) => (
                <SelectItem key={value} value={value} description={t(KINDS[value].note)}>
                  {kindLabel(value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {/* Fields as the chips' row reads them: only a gateway must be given its address. */}
        <label className="flex items-center gap-2 rounded-md border border-line-control bg-raised px-2.5 has-aria-invalid:border-failed has-focus-visible:border-ink has-focus-visible:outline-1 has-focus-visible:outline-offset-0">
          <Link2 aria-hidden="true" className="size-3.5 shrink-0 text-ink-3" />
          <input
            aria-label={t('admin.address')}
            data-field="baseUrl"
            aria-invalid={fields.baseUrl ? true : undefined}
            inputMode="url"
            placeholder={KINDS[kind].url ?? t('admin.models.gatewayAddress')}
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            className="h-9 min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        <label className="flex items-center gap-2 rounded-md border border-line-control bg-raised px-2.5 has-aria-invalid:border-failed has-focus-visible:border-ink has-focus-visible:outline-1 has-focus-visible:outline-offset-0">
          <KeyRound aria-hidden="true" className="size-3.5 shrink-0 text-ink-3" />
          <input
            aria-label={t('admin.apiKey')}
            data-field="key"
            aria-invalid={fields.key ? true : undefined}
            type="password"
            autoComplete="off"
            placeholder={t(was ? 'admin.keepKey' : 'admin.apiKey')}
            value={key}
            onChange={(event) => setKey(event.target.value)}
            className="h-9 min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        <p className="text-small text-ink-3">
          {kind === 'gateway' && !baseUrl && (
            <>
              <button
                type="button"
                className="font-medium text-ink-2 underline underline-offset-2 hover:text-ink"
                onClick={() => setBaseUrl(OPENROUTER)}
              >
                {t('admin.models.useOpenRouter')}
              </button>{' '}
              {t('admin.models.orLiteLLM')}{' '}
            </>
          )}
          {t('admin.models.keyAdvice')}
        </p>
        {Object.entries(fields).map(([field, message]) => (
          <p key={field} className="text-small text-failed">
            {message}
          </p>
        ))}
        {error && Object.keys(fields).length === 0 && <FormError>{error.message}</FormError>}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-3 pr-4 pl-5 max-md:px-4">
        <p className="min-w-0 text-small text-ink-3">{t('admin.models.checkKey')}</p>
        <Button variant="primary" type="submit" disabled={pending} title="⌘↵" className="ml-auto">
          {t(pending ? 'auth.checking' : was ? 'common.save' : 'admin.connect')}
        </Button>
      </div>
    </form>
  );
}

function DeleteDialog(props: {
  connection?: ModelConnection;
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const connection = props.connection;

  async function remove() {
    if (!connection) return;
    setPending(true);
    try {
      await api(`/api/model-connections/${connection.id}`, { method: 'DELETE' });
      props.onDeleted(connection.id);
      props.onClose();
    } catch (caught) {
      setError(asApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  return (
    <D.Dialog
      open={connection !== undefined}
      onOpenChange={(open) => {
        if (open) return;
        setError(undefined);
        props.onClose();
      }}
    >
      <D.DialogContent>
        <D.DialogTitle>{t('admin.deleteQ', { name: connection?.name ?? '' })}</D.DialogTitle>
        <D.DialogDescription>{t('admin.models.deleteText')}</D.DialogDescription>
        {error && <FormError>{error}</FormError>}
        <D.DialogFooter>
          <D.DialogClose asChild>
            <Button variant="quiet">{t('common.cancel')}</Button>
          </D.DialogClose>
          <Button variant="danger" disabled={pending} onClick={() => void remove()}>
            {t('admin.deleteConnection')}
          </Button>
        </D.DialogFooter>
      </D.DialogContent>
    </D.Dialog>
  );
}
