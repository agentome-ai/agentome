import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, asApiError } from '../api';
import { type Key, t } from '../i18n';
import { frame, PageHeader } from '../shell/page-header';
import { LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FormError } from '../ui/field';
import { Textarea } from '../ui/input';
import { Properties, Property } from '../ui/properties';
import { useMe } from '../session';
import { FREE_AGENTS, type License, licenseDay, overWords, useLicense } from './license-data';
import { TrialForm } from './trial';

// Admin → License: Free or whom Agentome is licensed to and until when, the
// agents, where the installation is over Free, the installation's ID a key can be made out to,
// and the field a key goes into. Visible to the company, so the term is never a surprise.

const stateWords: Record<License['status'], Key> = {
  free: 'admin.license.free',
  valid: 'admin.license.active',
  grace: 'admin.license.grace',
  read_only: 'admin.license.readOnly',
};

function Agents({ license }: { license: License }) {
  const { agents } = license;
  if (!license.enterprise) {
    return (
      <>
        {t('admin.license.activeCount', { count: agents.active })}
        <span className="text-ink-3"> {t('admin.license.ofFree', { limit: FREE_AGENTS })}</span>
      </>
    );
  }
  const over = agents.limit !== null && agents.peak > agents.limit;
  return (
    <>
      {t('admin.license.activeCount', { count: agents.active })}
      {agents.limit !== null && (
        <span className="text-ink-3">
          {' '}
          {t('admin.license.ofLimit', { limit: agents.limit, peak: agents.peak })}
        </span>
      )}
      {over && (
        <span className="mt-0.5 block text-small text-waiting">
          {t('admin.license.overPlan', {
            n: agents.peak - (agents.limit ?? 0),
          })}
        </span>
      )}
    </>
  );
}

export function LicensePage() {
  const me = useMe();
  const { license, setLicense } = useLicense();
  const [params, setParams] = useSearchParams();
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [applied, setApplied] = useState(false);

  async function applyKey(value: string) {
    setPending(true);
    setError(undefined);
    setApplied(false);
    try {
      setLicense(await api<License>('/api/admin/license', { method: 'PUT', body: { key: value } }));
      setKey('');
      setApplied(true);
    } catch (caught) {
      setKey(value);
      setError(asApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  function apply(event: FormEvent) {
    event.preventDefault();
    if (!key.trim() || pending) return;
    void applyKey(key);
  }

  // The trial email's Activate button: the key comes in the address and goes in at once.
  const fromLink = params.get('key');
  const taken = useRef(false);
  useEffect(() => {
    if (!fromLink || taken.current) return;
    taken.current = true;
    setParams({}, { replace: true });
    // applyKey changes on every render; the link is taken once.
    void applyKey(fromLink);
  }, [fromLink, setParams]);

  return (
    <>
      <PageHeader
        title={t('admin.license')}
        crumbs={[{ label: t('section.admin'), to: '/admin' }]}
      />
      <div className={cn(frame.wide, 'grid gap-10 pt-8 pb-24')}>
        {!license ? (
          <LoadingState label={t('admin.license.loading')} />
        ) : (
          <section aria-labelledby="license-terms" className="grid gap-4">
            <h2 id="license-terms" className="text-section">
              {license.trial
                ? license.enterprise
                  ? t('admin.license.trialFor', { company: license.company ?? '' })
                  : t('admin.license.free')
                : license.company
                  ? t('admin.license.to', { company: license.company })
                  : t('admin.license.free')}
            </h2>
            <Properties className="grid-cols-[140px_minmax(0,1fr)]">
              <Property label={t('admin.license.state')}>
                <span
                  className={cn(
                    (license.status === 'valid' || license.status === 'free') && 'text-ink',
                    license.status === 'grace' && 'text-waiting',
                    license.status === 'read_only' && 'text-failed',
                  )}
                >
                  {license.trial && license.status === 'valid'
                    ? t('admin.license.trial')
                    : license.trial && license.status !== 'read_only'
                      ? t('admin.license.trialEnded')
                      : t(stateWords[license.status])}
                </span>
              </Property>
              {license.expiresAt && (
                <Property
                  label={t(license.trial ? 'admin.license.trialEnds' : 'admin.license.validUntil')}
                >
                  {licenseDay(license.expiresAt)}
                </Property>
              )}
              {license.graceEndsAt && (
                <Property label={t('admin.license.graceEnds')}>
                  {licenseDay(license.graceEndsAt)}
                </Property>
              )}
              <Property label={t('section.agents')}>
                <Agents license={license} />
              </Property>
              {license.id && (
                <Property label={t('admin.license.id')}>
                  <span className="font-mono text-small text-ink-2">{license.id}</span>
                </Property>
              )}
              <Property label={t('admin.license.installationId')}>
                <span className="font-mono text-small text-ink-2 select-all">
                  {license.installationId}
                </span>
              </Property>
            </Properties>
            {license.status === 'read_only' && (
              <div className="grid gap-2 text-small">
                <p className="text-ink">{t('admin.license.overHere')}</p>
                <ul className="grid list-disc gap-1 pl-5 text-ink-2">
                  {license.over.map((item) => (
                    <li key={item}>{overWords(item)}</li>
                  ))}
                </ul>
                <p className="max-w-170 text-ink-3">{t('admin.license.cutBack')}</p>
              </div>
            )}
            <p className="max-w-170 text-small text-ink-3">
              {t('admin.license.about', { count: FREE_AGENTS })}
            </p>
          </section>
        )}

        {license && !license.enterprise && !license.trial && (
          <TrialForm
            email={me.email}
            company={license.company ?? ''}
            installation={license.installationId}
          />
        )}

        <form
          noValidate
          onSubmit={apply}
          className="grid max-w-170 gap-3"
          aria-labelledby="license-key"
        >
          <h2 id="license-key" className="text-section">
            {t('admin.license.newKey')}
          </h2>
          <Textarea
            aria-label={t('admin.license.key')}
            value={key}
            placeholder="agentome-license-v1.…"
            className="min-h-24 font-mono text-small break-all"
            onChange={(event) => {
              setKey(event.target.value);
              setApplied(false);
            }}
          />
          {error && <FormError>{error}</FormError>}
          {applied && <p className="text-small text-done">{t('admin.license.applied')}</p>}
          <div>
            <Button type="submit" variant="primary" disabled={pending || !key.trim()}>
              {t(pending ? 'admin.license.applying' : 'admin.license.apply')}
            </Button>
          </div>
        </form>
      </div>
    </>
  );
}
