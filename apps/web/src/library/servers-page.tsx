import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ApiError, api, asApiError } from '../api';
import { useMe } from '../session';
import { Button } from '../ui/button';
import { FormError } from '../ui/field';
import { AddServerDialog, ServerPane, serverNote, takeReturn } from './mcp-servers';
import { ListFilter, ListItem, ListPage, ListPageState, matches, Pane } from './pane';
import type { McpServer } from './skills-data';
import {
  serverHolders,
  usedByMatches,
  usedByNote,
  usedByOptions,
  useLibraryUsage,
} from './usage-data';
import { FilterSelect } from '../ui/filter-select';

/**
 * /mcp-servers: the remote MCP servers a person may give their agents, laid out as Skills is.
 * The pick is in the address; a server's sign-in comes back here with how it went.
 */
export function ServersPage() {
  const me = useMe();
  const admin = me.role === 'admin';
  const navigate = useNavigate();
  const [servers, setServers] = useState<McpServer[] | ApiError>();
  const [adding, setAdding] = useState(false);
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('');
  const [usedBy, setUsedBy] = useState('any');
  const [signIn, setSignIn] = useState('any');
  const { usage, reload: reloadUsage } = useLibraryUsage();
  const load = useCallback(async () => {
    try {
      setServers((await api<{ servers: McpServer[] }>('/api/library/mcp')).servers);
    } catch (caught) {
      setServers(asApiError(caught));
    }
    reloadUsage();
  }, [reloadUsage]);
  useEffect(() => void load(), [load]);

  // How an OAuth sign-in went: the server's callback comes back with it in the address, said
  // once and then taken out of the address.
  const [notice, setNotice] = useState<{ signedIn?: string; error?: string }>();
  const left = useRef(false);
  useEffect(() => {
    if (left.current) return;
    const signedIn = params.get('mcpSignedIn') ?? undefined;
    const error = params.get('mcpError') ?? undefined;
    if (!signedIn && !error) return;
    // Started from an agent's settings, it ends there; a refusal is said here, with the server.
    const from = takeReturn();
    if (signedIn && from) {
      left.current = true;
      void navigate(from, { replace: true });
      return;
    }
    setNotice({ signedIn, error });
    const next = new URLSearchParams(params);
    next.delete('mcpSignedIn');
    next.delete('mcpError');
    setParams(next, { replace: true });
  }, [params, setParams, navigate]);

  const pick = (id?: string) => setParams(id ? { server: id } : {});

  if (!servers || servers instanceof ApiError) {
    return <ListPageState title="Tools" what="tools" error={servers} onRetry={load} />;
  }

  const needsSignIn = (each: McpServer) => each.auth === 'oauth' && !each.signedIn;
  const shown = servers.filter(
    (each) =>
      matches(
        filter,
        `${each.name} ${each.description} ${each.tools.map((tool) => tool.name).join(' ')}`,
      ) &&
      usedByMatches(usedBy, serverHolders(usage, each.id)) &&
      (signIn === 'any' || (signIn === 'needed') === needsSignIn(each)),
  );
  const filtering = filter.trim() !== '' || usedBy !== 'any' || signIn !== 'any';
  // What the address names; without a name, the server the browser has just signed in to, or
  // the first of the list. A phone shows the list until something is named.
  const named = params.has('server');
  const server = named
    ? servers.find((each) => each.id === params.get('server'))
    : (servers.find((each) => each.name === notice?.signedIn) ?? shown[0]);

  return (
    <>
      <ListPage
        title="Tools"
        named={named}
        head={
          <>
            <span className="text-small text-ink-3 tabular-nums">
              {servers.length} {servers.length === 1 ? 'server' : 'servers'}
            </span>
            {admin && (
              <Button size="sm" variant="quiet" onClick={() => setAdding(true)}>
                Add an MCP server
              </Button>
            )}
          </>
        }
        list={
          <>
            {servers.length > 0 && (
              <div role="search" className="grid gap-2 px-4 pb-2">
                <ListFilter label="Search tools" value={filter} onChange={setFilter} slash />
                <div className="flex flex-wrap gap-2">
                  {usage && (
                    <FilterSelect
                      label="Used by"
                      value={usedBy}
                      onChange={setUsedBy}
                      options={usedByOptions(usage)}
                    />
                  )}
                  {servers.some(needsSignIn) && (
                    <FilterSelect
                      label="Sign-in"
                      value={signIn}
                      onChange={setSignIn}
                      options={[
                        { value: 'any', label: 'Any sign-in' },
                        { value: 'ready', label: 'Ready to use' },
                        { value: 'needed', label: 'Needs your sign-in' },
                      ]}
                    />
                  )}
                </div>
              </div>
            )}
            {servers.length === 0 ? (
              <p className="px-4 pb-2 text-small text-ink-3">
                An MCP server gives agents more tools, such as your tracker's. Its secret stays on
                Agentome.
              </p>
            ) : shown.length === 0 ? (
              <p className="px-4 pb-2 text-small text-ink-3">
                {filtering && (usedBy !== 'any' || signIn !== 'any')
                  ? 'No server matches these filters.'
                  : `No server has “${filter.trim()}” in its name, description or tools.`}
              </p>
            ) : (
              <ul
                aria-label="MCP servers"
                className="grid grid-cols-[minmax(0,1fr)] border-t border-line"
              >
                {shown.map((each) => (
                  <ListItem
                    key={each.id}
                    name={each.name}
                    note={serverNote(each)}
                    query={filter}
                    usedBy={usedByNote(serverHolders(usage, each.id))}
                    current={each.id === server?.id}
                    onPick={() => pick(each.id)}
                  />
                ))}
              </ul>
            )}
          </>
        }
      >
        {notice?.error && (
          <div className="max-w-260 px-4 pt-4 md:px-10">
            <FormError>Couldn't sign in: {notice.error}</FormError>
          </div>
        )}
        {server ? (
          <ServerPane
            key={server.id}
            server={server}
            me={me}
            signedIn={notice?.signedIn === server.name}
            onBack={() => pick()}
            onChanged={load}
            onDeleted={async () => {
              pick();
              await load();
            }}
          />
        ) : (
          <Pane label="MCP servers" back="MCP servers" onBack={() => pick()}>
            <p className="text-ink-3">
              {named
                ? 'This server is not here any more. Pick another from the list.'
                : admin
                  ? 'No MCP servers yet. Add a remote one, then give it to an agent from its Tools & policies.'
                  : 'No MCP servers yet. An admin adds them, then you give one to your agent from its Tools & policies.'}
            </p>
          </Pane>
        )}
      </ListPage>
      {adding && (
        <AddServerDialog
          onClose={() => setAdding(false)}
          onAdded={async (id) => {
            await load();
            pick(id);
          }}
        />
      )}
    </>
  );
}
