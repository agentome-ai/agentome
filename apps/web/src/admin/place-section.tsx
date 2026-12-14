import { CODING_PLANS } from '@agentome/shared';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { Button } from '../ui/button';
import * as D from '../ui/dialog';
import { Presence } from '../ui/status';
import { Switch } from '../ui/switch';
import { PlaceTerminal } from './place-terminal';
import { type Key, t, tn } from '../i18n';

// A person's own place on the company's server: a container of theirs, made by the platform,
// that runs their agents under their subscription while they work in Agentome. Nothing to
// install on their computer. Shown above the computers when the installation has places.

type PlaceView = {
  available: boolean;
  /** Whether people's own computers may run agents here; off, agents run only on the server. */
  computers?: boolean;
  /** Whether an admin lets places here work while their people are away. */
  awayAllowed?: boolean;
  place: null | {
    seatId: string | null;
    state: 'none' | 'asleep' | 'awake' | 'unknown';
    signedOut: string[];
    /** The plan each signed-in CLI names there; absent from an older server. */
    plans?: Record<string, string>;
    lastSeenAt: string | null;
    /** Whether the person lets it take runs while they are away. */
    worksWhileAway?: boolean;
    agents: { id: string; name: string }[];
    /** On Docker, what its volumes hold and may hold; null where the launcher does not count. */
    disk?: { usedBytes: number; limitBytes: number } | null;
  };
};

/** The CLIs a place signs in to, and how their plans read. */
const CLIS = [
  { engine: 'claude-code', name: 'Claude Code' },
  { engine: 'codex', name: 'Codex' },
] as const;

const PLANS: Record<string, string | Key> = {
  key: 'admin.place.signedIn',
  free: 'Claude Free',
  pro: 'Claude Pro',
  max: 'Claude Max',
  team: 'Claude Team',
  enterprise: 'Claude Enterprise',
  token: 'admin.place.plan.token',
  chatgpt: 'admin.place.plan.chatgpt',
  'api-key': 'admin.place.plan.apiKey',
};

// Product names stay as they are; the rest are keys of the dictionary.
const planText = (plan: string) => {
  const known = PLANS[plan];
  if (!known) return plan;
  return known.startsWith('admin.') ? t(known as Key) : known;
};

/** What a place's CLI is signed in with, as its worker last said. */
export function subscriptionOf(
  place: Pick<NonNullable<PlaceView['place']>, 'signedOut' | 'plans'>,
  engine: string,
): { text: string; signedIn: boolean } {
  if (place.signedOut.includes(engine))
    return { text: t('admin.place.notSignedIn'), signedIn: false };
  const plan = place.plans?.[engine];
  // A plan the page does not know yet is shown as the CLI named it.
  return { text: plan ? planText(plan) : t('admin.place.signedIn'), signedIn: true };
}

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

const STATE: Record<NonNullable<PlaceView['place']>['state'], Key> = {
  awake: 'admin.place.awake',
  asleep: 'admin.place.asleep',
  none: 'admin.place.none',
  unknown: 'admin.place.unknown',
};

export function PlaceSection(props: { onComputers?: (on: boolean) => void; admin?: boolean }) {
  const { onComputers } = props;
  const [confirmingAway, setConfirmingAway] = useState(false);
  const [view, setView] = useState<PlaceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [terminal, setTerminal] = useState(false);

  const load = useCallback(async () => {
    try {
      const loaded = await api<PlaceView>('/api/me/place');
      setView(loaded);
      onComputers?.(loaded.computers ?? true);
    } catch {
      // A place is an extra: the computers below still load without it.
      setView({ available: false, place: null });
    }
  }, [onComputers]);
  useEffect(() => void load(), [load]);

  const act = async (path: string, method: 'POST' | 'DELETE' = 'POST') => {
    setBusy(true);
    setError(null);
    try {
      const next = await api<PlaceView | undefined>(path, { method });
      if (next) setView(next);
      else await load();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const put = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      setView(await api<PlaceView>(path, { method: 'PUT', body }));
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!view?.available) return null;
  const place = view.place;
  const claudeOut = place?.signedOut.includes('claude-code') ?? false;
  const allowed = view.awayAllowed ?? true;
  const away = allowed && (place?.worksWhileAway ?? false);
  const stateText =
    place?.state === 'asleep' && away
      ? t('admin.place.asleepAway')
      : place && t(STATE[place.state]);

  return (
    <section aria-labelledby="place-heading" className="mb-8 border-t border-line pt-4">
      <h2 id="place-heading" className="text-section text-ink">
        {t('admin.place.title')}
      </h2>
      {place === null ? (
        <>
          <p className="mt-2 max-w-[72ch] text-read text-ink-2">{t('admin.place.intro')}</p>
          <div className="mt-3">
            <Button variant="primary" disabled={busy} onClick={() => void act('/api/me/place')}>
              {busy ? t('admin.place.making') : t('admin.place.make')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-2 text-read text-ink-2" aria-live="polite">
            <Presence online={place.state === 'awake'}>{stateText}</Presence>
          </p>
          {place.disk && place.disk.usedBytes > place.disk.limitBytes && (
            <p role="alert" className="mt-3 max-w-[72ch] text-read text-failed">
              {t('admin.place.full', {
                used: gb(place.disk.usedBytes),
                limit: gb(place.disk.limitBytes),
              })}
            </p>
          )}
          {claudeOut && (
            <p className="mt-3 max-w-[72ch] text-read text-ink-2">
              {tn('admin.place.claudeOut', { claude: <code>claude</code> })}
            </p>
          )}
          {place.seatId !== null && (
            <div className="mt-4 max-w-[72ch]">
              <h3 className="text-read font-medium text-ink">{t('admin.place.subscriptions')}</h3>
              <dl className="mt-2 divide-y divide-line border-y border-line">
                {CLIS.map((cli) => {
                  const { text, signedIn } = subscriptionOf(place, cli.engine);
                  return (
                    <div key={cli.engine} className="flex items-center justify-between gap-3 py-2">
                      <dt className="text-ink">{cli.name}</dt>
                      <dd className={signedIn ? 'text-ink' : 'text-ink-3'}>{text}</dd>
                    </div>
                  );
                })}
                {CODING_PLANS.filter((plan) => place.plans?.[plan.id]).map((plan) => (
                  <div key={plan.id} className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-ink">{plan.name}</dt>
                    <dd className="text-ink">{t('admin.place.signedIn')}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-2 text-small text-ink-3">
                {tn('admin.place.codingPlans', {
                  command: <code className="whitespace-nowrap">agentome-seat sign-in glm</code>,
                  kimi: <code>kimi</code>,
                  minimax: <code>minimax</code>,
                  qwen: <code>qwen</code>,
                })}
              </p>
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant={claudeOut ? 'primary' : 'secondary'} onClick={() => setTerminal(true)}>
              {t('admin.place.openTerminal')}
            </Button>
            {place.state === 'asleep' && (
              <Button disabled={busy} onClick={() => void act('/api/me/place/wake')}>
                {t('admin.place.wake')}
              </Button>
            )}
            {place.state === 'awake' && (
              <Button disabled={busy} onClick={() => void act('/api/me/place/sleep')}>
                {t('admin.place.sleep')}
              </Button>
            )}
            <Button variant="quiet" disabled={busy} onClick={() => setDeleting(true)}>
              {t('admin.place.delete')}
            </Button>
          </div>
          <div className="mt-6 flex max-w-[72ch] items-start gap-3">
            <Switch
              id="place-away"
              className="mt-1.5"
              checked={away}
              disabled={busy || !allowed}
              aria-describedby="place-away-hint"
              onCheckedChange={(on) =>
                on ? setConfirmingAway(true) : void put('/api/me/place/away', { on: false })
              }
            />
            <div className="grid gap-0.5">
              <label htmlFor="place-away" className="text-read font-medium text-ink">
                {t('admin.place.away')}
              </label>
              <p id="place-away-hint" className="text-read text-ink-2">
                {!allowed
                  ? t('admin.place.awayOff')
                  : away
                    ? t('admin.place.awayOn')
                    : t('admin.place.awayWait')}
              </p>
            </div>
          </div>
        </>
      )}
      {props.admin && (
        <div className="mt-6 flex max-w-[72ch] items-start gap-3 border-t border-line pt-4">
          <Switch
            id="places-away"
            className="mt-1.5"
            checked={allowed}
            disabled={busy}
            aria-describedby="places-away-hint"
            onCheckedChange={(on) => void put('/api/admin/places/away', { allowed: on })}
          />
          <div className="grid gap-0.5">
            <label htmlFor="places-away" className="text-read font-medium text-ink">
              {t('admin.place.allowAway')}
            </label>
            <p id="places-away-hint" className="text-read text-ink-2">
              {t('admin.place.allowAwayText')}
            </p>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-failed">
          {error}
        </p>
      )}
      <PlaceTerminal
        open={terminal}
        onClose={() => {
          setTerminal(false);
          void load();
        }}
      />
      <D.Dialog open={confirmingAway} onOpenChange={setConfirmingAway}>
        <D.DialogContent>
          <D.DialogTitle>{t('admin.place.awayTitle')}</D.DialogTitle>
          <D.DialogDescription>{t('admin.place.awayText')}</D.DialogDescription>
          <D.DialogFooter>
            <D.DialogClose asChild>
              <Button variant="quiet">{t('common.cancel')}</Button>
            </D.DialogClose>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                void put('/api/me/place/away', { on: true }).then(
                  (done) => done && setConfirmingAway(false),
                )
              }
            >
              {t('admin.place.away')}
            </Button>
          </D.DialogFooter>
        </D.DialogContent>
      </D.Dialog>
      <D.Dialog open={deleting} onOpenChange={setDeleting}>
        <D.DialogContent>
          <D.DialogTitle>{t('admin.place.deleteTitle')}</D.DialogTitle>
          <D.DialogDescription>{t('admin.place.deleteText')}</D.DialogDescription>
          <D.DialogFooter>
            <D.DialogClose asChild>
              <Button variant="quiet">{t('common.cancel')}</Button>
            </D.DialogClose>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() =>
                void act('/api/me/place', 'DELETE').then((done) => done && setDeleting(false))
              }
            >
              {t('admin.place.delete')}
            </Button>
          </D.DialogFooter>
        </D.DialogContent>
      </D.Dialog>
    </section>
  );
}
