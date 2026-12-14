import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { type ApiError, api, asApiError } from '../api';
import { t } from '../i18n';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, ErrorState, LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FormError } from '../ui/field';
import { Panel } from './panel';

// Jira accounts: the Jira connections that act as this person, because an agent of theirs
// takes the issues. Each needs their own sign-in to Jira; until then, its issues
// wait. Signing in leaves for Jira and comes back here with how it went.

export type JiraAccount = {
  connectionId: string;
  project: { id: string; name: string };
  agent: { id: string; name: string };
  baseUrl: string;
  projectKey: string;
  signedIn: boolean;
  accountLogin: string | null;
};

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    // Not an address: shown as it is.
    return url;
  }
}

const whereOf = (account: JiraAccount) =>
  t('settings.jira.where', { key: account.projectKey, host: hostOf(account.baseUrl) });

export function JiraAccountsPage() {
  const [accounts, setAccounts] = useState<JiraAccount[]>();
  const [error, setError] = useState<ApiError>();
  const [pending, setPending] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [params, setParams] = useSearchParams();
  // What the return from Jira said, kept after the address is cleaned.
  const [returned] = useState(() => ({
    signedIn: params.get('jiraSignedIn'),
    error: params.get('jiraError'),
  }));
  useEffect(() => {
    if (params.has('jiraSignedIn') || params.has('jiraError')) setParams({}, { replace: true });
  }, [params, setParams]);

  const load = useCallback(async () => {
    setError(undefined);
    try {
      setAccounts(
        (await api<{ accounts: JiraAccount[] }>('/api/connections/jira/accounts')).accounts,
      );
    } catch (caught) {
      setError(asApiError(caught));
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function act(account: JiraAccount) {
    setPending(account.connectionId);
    setFailed(undefined);
    try {
      const path = `/api/connections/${account.connectionId}/sign-in`;
      if (account.signedIn) {
        await api(path, { method: 'DELETE' });
        await load();
      } else {
        const { url } = await api<{ url: string }>(path, { method: 'POST' });
        // Cleared first: a page the browser brings back from its cache keeps its state.
        setPending(undefined);
        window.location.assign(url);
        return;
      }
    } catch (caught) {
      setFailed(asApiError(caught).message);
    }
    setPending(undefined);
  }

  return (
    <>
      <PageHeader
        title={t('shell.jiraAccounts')}
        titleIn="bar"
        phoneBack={{ label: t('shell.more'), to: '/more' }}
      />
      <div className={cn('grid gap-6 pt-8 pb-24 max-md:gap-5 max-md:pt-3', frame.read)}>
        {returned.signedIn && (
          <p role="status" className="text-ink-2 max-md:mx-3.5">
            {t('settings.jira.signedInTo', { host: returned.signedIn })}
          </p>
        )}
        {returned.error && (
          <FormError>{t('settings.jira.didntFinish', { error: returned.error })}</FormError>
        )}
        {failed && <FormError>{failed}</FormError>}
        {error ? (
          <ErrorState title={t('settings.jira.loadFailed')} onRetry={() => void load()}>
            {error.message}
          </ErrorState>
        ) : !accounts ? (
          <LoadingState label={t('settings.jira.loading')} />
        ) : accounts.length === 0 ? (
          <EmptyState title={t('settings.jira.empty')}>{t('settings.jira.emptyText')}</EmptyState>
        ) : (
          <Panel title={t('settings.jira.panel')}>
            {accounts.map((account) => (
              <div
                key={account.connectionId}
                className="flex items-center gap-6 px-4 py-3 max-md:flex-col max-md:items-stretch max-md:gap-2 max-md:px-3.5"
              >
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <p className="truncate font-medium">{whereOf(account)}</p>
                  <p className="truncate text-small text-ink-3">
                    {t('settings.jira.issuesTo', {
                      project: account.project.name,
                      agent: account.agent.name,
                    })}
                  </p>
                </div>
                <p
                  className={cn(
                    'shrink-0 truncate',
                    account.signedIn ? 'text-ink-2' : 'text-failed',
                  )}
                >
                  {account.signedIn
                    ? t('settings.jira.signedInAs', {
                        login: account.accountLogin ?? t('settings.jira.you'),
                      })
                    : t('settings.jira.notSignedIn')}
                </p>
                <Button
                  variant={account.signedIn ? 'secondary' : 'primary'}
                  className="shrink-0"
                  disabled={pending !== undefined}
                  aria-label={t(
                    account.signedIn ? 'settings.jira.signOutOf' : 'settings.jira.signInTo',
                    {
                      where: whereOf(account),
                    },
                  )}
                  onClick={() => void act(account)}
                >
                  {t(
                    pending === account.connectionId
                      ? account.signedIn
                        ? 'settings.jira.signingOut'
                        : 'settings.jira.opening'
                      : account.signedIn
                        ? 'settings.jira.signOut'
                        : 'settings.jira.signIn',
                  )}
                </Button>
              </div>
            ))}
          </Panel>
        )}
      </div>
    </>
  );
}
