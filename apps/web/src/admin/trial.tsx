import { type FormEvent, useId, useState } from 'react';
import { t, tn } from '../i18n';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Field, FormError } from '../ui/field';
import { Input } from '../ui/input';

// A 30-day trial key of Enterprise from agentome.ai, asked for by the admin's own
// browser: the server may have no way out, the admin's computer usually has. The key comes by
// email, with a link that brings it to Admin → License here.

export const TRIAL_URL = 'https://agentome.ai/api/trial';

export type TrialAsk = {
  email: string;
  company: string;
  installation: string;
  /** Whether agentome.ai may write to the address with news. */
  consent: boolean;
};

/** Asks for a trial key; throws an Error with words to show when it does not go out. */
export async function askTrial(ask: TrialAsk): Promise<void> {
  let response: Response;
  try {
    response = await fetch(TRIAL_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...ask, url: window.location.origin }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error(t('admin.trial.unreachable'));
  }
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  // agentome.ai answers in English, as the server's API does.
  throw new Error(body?.error?.message ?? t('admin.trial.failed'));
}

/** A checkbox with its label beside it and a line under the label. */
export function CheckField(props: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="grid grid-cols-[16px_minmax(0,1fr)] items-start gap-x-3 gap-y-0.5">
      <Checkbox
        id={id}
        checked={props.checked}
        onCheckedChange={(value) => props.onChange(value === true)}
        aria-describedby={props.hint ? `${id}-hint` : undefined}
        className="mt-0.5"
      />
      <label htmlFor={id} className="text-ink">
        {props.label}
      </label>
      {props.hint && (
        <p id={`${id}-hint`} className="col-start-2 text-small text-ink-3">
          {props.hint}
        </p>
      )}
    </div>
  );
}

/** Admin → License without a key: the email the trial key goes to, and the ask. */
export function TrialForm(props: { email: string; company: string; installation: string }) {
  const [email, setEmail] = useState(props.email);
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [sentTo, setSentTo] = useState<string>();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      await askTrial({
        email: email.trim(),
        company: props.company,
        installation: props.installation,
        consent,
      });
      setSentTo(email.trim());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <form noValidate onSubmit={submit} className="grid max-w-170 gap-4" aria-labelledby="trial">
      <div className="grid gap-1">
        <h2 id="trial" className="text-section">
          {t('admin.trial.title')}
        </h2>
        <p className="text-small text-ink-3">{t('admin.trial.text')}</p>
      </div>
      {sentTo ? (
        <p role="status" className="text-small text-ink">
          {tn('admin.trial.sent', {
            email: sentTo,
            activate: <b className="font-medium">{t('admin.trial.activate')}</b>,
          })}
        </p>
      ) : (
        <>
          <Field label={t('auth.field.email')}>
            {(control) => (
              <Input
                {...control}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            )}
          </Field>
          <CheckField
            label={t('admin.trial.news')}
            hint={t('admin.trial.newsHint')}
            checked={consent}
            onChange={setConsent}
          />
          {error && <FormError>{error}</FormError>}
          <div>
            <Button type="submit" disabled={pending || !email.trim()}>
              {t(pending ? 'admin.trial.sending' : 'admin.trial.send')}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}
