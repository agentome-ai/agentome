import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, asApiError } from '../api';
import { type Key, t } from '../i18n';
import { Button } from '../ui/button';
import { Field, FormError, PasswordInput } from '../ui/field';
import { Input } from '../ui/input';
import { AuthPage, looksLikeEmail, useFocusFirstError } from './auth-page';

// better-auth's messages are terse; these say what to do next.
const signInErrors: Record<string, Key> = {
  invalid_email_or_password: 'auth.error.wrongPassword',
  rate_limited: 'auth.error.rateLimited',
};

// The second step's: a wrong code, a sign-in that waited too long, too many wrong codes.
const codeErrors: Record<string, Key> = {
  invalid_code: 'auth.error.code',
  invalid_backup_code: 'auth.error.backupCode',
  rate_limited: 'auth.error.rateLimited',
  account_temporarily_locked: 'auth.error.locked',
};
// After these the sign-in itself is over, and the password comes first again.
const signInAgain: Record<string, Key> = {
  invalid_two_factor_cookie: 'auth.error.waitedTooLong',
  too_many_attempts_request_new_code: 'auth.error.tooManyCodes',
};

// What Keycloak's sign-in comes back with, in ?error=.
const keycloakErrors: Record<string, Key> = {
  account_disabled: 'auth.keycloak.disabled',
  access_denied: 'auth.keycloak.denied',
  not_in_group: 'auth.keycloak.noGroup',
  account_not_linked: 'auth.keycloak.notLinked',
};
const keycloakError = (code: string) => {
  const known = keycloakErrors[code.toLowerCase()];
  return known ? t(known) : t('auth.keycloak.failed', { code });
};

const translated = (key: Key | undefined) => (key ? t(key) : undefined);

// Only a path on this site: an address from the query string must not send anyone away.
const safeNext = (next: string | null) =>
  next?.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';

export function LoginPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const returned = params.get('error');
  const [formError, setFormError] = useState(returned ? keycloakError(returned) : undefined);
  const [pending, setPending] = useState(false);
  const [keycloak, setKeycloak] = useState(false);
  // Off, the company signs everyone in through Keycloak, with its second factor.
  const [password, setPassword] = useState(true);
  // The password was right and the person turned the second step on: a code comes next.
  const [challenge, setChallenge] = useState(false);
  const [backup, setBackup] = useState(false);
  const [codeError, setCodeError] = useState<string>();
  const formRef = useFocusFirstError(errors);

  useEffect(() => {
    api<{ keycloak: boolean; password?: boolean }>('/api/setup').then(
      (setup) => {
        setKeycloak(setup.keycloak);
        setPassword(setup.password !== false);
      },
      () => setKeycloak(false),
    );
  }, []);

  // better-auth answers the address of Keycloak's sign-in, and Keycloak sends the browser back
  // through the server to where the person was going.
  async function withKeycloak() {
    setPending(true);
    setFormError(undefined);
    try {
      const { url } = await api<{ url: string }>('/api/auth/sign-in/social', {
        body: {
          provider: 'keycloak',
          callbackURL: safeNext(params.get('next')),
          errorCallbackURL: '/login',
        },
      });
      window.location.assign(url);
    } catch (caught) {
      setFormError(asApiError(caught).message);
      setPending(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email')).trim();
    const password = String(form.get('password'));
    const invalid = {
      email: looksLikeEmail(email) ? undefined : t('auth.field.emailInvalid'),
      password: password ? undefined : t('auth.field.passwordMissing'),
    };
    setErrors(invalid);
    setFormError(undefined);
    if (invalid.email || invalid.password) return;
    setPending(true);
    try {
      const answer = await api<{ twoFactorRedirect?: boolean }>('/api/auth/sign-in/email', {
        body: { email, password },
      });
      if (answer.twoFactorRedirect) {
        setChallenge(true);
        setPending(false);
        return;
      }
      navigate(safeNext(params.get('next')), { replace: true });
    } catch (caught) {
      const error = asApiError(caught);
      if (error.code === 'setup_required') return navigate('/setup', { replace: true });
      setFormError(translated(signInErrors[error.code]) ?? error.message);
      setPending(false);
    }
  }

  async function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code')).trim();
    if (!code) {
      return setCodeError(t(backup ? 'auth.code.missingBackup' : 'auth.code.missing'));
    }
    setPending(true);
    setCodeError(undefined);
    try {
      await api(
        backup ? '/api/auth/two-factor/verify-backup-code' : '/api/auth/two-factor/verify-totp',
        { body: { code } },
      );
      navigate(safeNext(params.get('next')), { replace: true });
    } catch (caught) {
      const error = asApiError(caught);
      const over = translated(signInAgain[error.code]);
      if (over) {
        setChallenge(false);
        setFormError(over);
      } else {
        setCodeError(translated(codeErrors[error.code]) ?? error.message);
      }
      setPending(false);
    }
  }

  if (challenge) {
    return (
      <AuthPage
        title={t('auth.code.title')}
        description={t(backup ? 'auth.code.backupHint' : 'auth.code.appHint')}
      >
        <form noValidate onSubmit={submitCode} className="grid gap-4">
          <Field label={t(backup ? 'auth.code.backupLabel' : 'auth.code.label')} error={codeError}>
            {(control) => (
              <Input
                {...control}
                key={backup ? 'backup' : 'app'}
                name="code"
                autoFocus
                autoComplete="one-time-code"
                inputMode={backup ? 'text' : 'numeric'}
              />
            )}
          </Field>
          <Button type="submit" variant="primary" disabled={pending} className="mt-2 w-full">
            {t(pending ? 'auth.checking' : 'auth.signIn')}
          </Button>
        </form>
        <div className="mt-6 flex flex-wrap justify-between gap-2">
          <Button
            variant="quiet"
            onClick={() => {
              setBackup(!backup);
              setCodeError(undefined);
            }}
          >
            {t(backup ? 'auth.code.useApp' : 'auth.code.useBackup')}
          </Button>
          <Button variant="quiet" onClick={() => setChallenge(false)}>
            {t('auth.back')}
          </Button>
        </div>
      </AuthPage>
    );
  }

  return (
    <AuthPage title={t('auth.signIn.title')}>
      {keycloak && (
        <>
          <Button
            type="button"
            className="w-full"
            disabled={pending}
            onClick={() => void withKeycloak()}
          >
            {t('auth.signIn.keycloak')}
          </Button>
          {password && (
            <p className="my-5 flex items-center gap-3 text-small text-ink-3 before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
              {t('auth.signIn.orPassword')}
            </p>
          )}
        </>
      )}
      {!password && !keycloak && (
        <p role="status" className="text-ink-2">
          {t('auth.signIn.keycloakOnly')}
        </p>
      )}
      {!password && formError && (
        <div className="mt-4">
          <FormError>{formError}</FormError>
        </div>
      )}
      {/* Back from the page that set a new password, which signed the person out everywhere. */}
      {params.get('reset') === 'done' && (
        <p role="status" className="mb-5 text-ink-2">
          {t('auth.signIn.passwordChanged')}
        </p>
      )}
      {password && (
        <form ref={formRef} noValidate onSubmit={submit} className="grid gap-4">
          <Field label={t('auth.field.email')} error={errors.email}>
            {(control) => <Input {...control} name="email" type="email" autoComplete="email" />}
          </Field>
          <Field label={t('auth.field.password')} error={errors.password}>
            {(control) => (
              <PasswordInput {...control} name="password" autoComplete="current-password" />
            )}
          </Field>
          {formError && <FormError>{formError}</FormError>}
          <Button type="submit" variant="primary" disabled={pending} className="mt-2 w-full">
            {t(pending ? 'auth.signingIn' : 'auth.signIn')}
          </Button>
        </form>
      )}
      <p className="mt-6 text-ink-2">
        {t(keycloak ? 'auth.signIn.noAccountKeycloak' : 'auth.signIn.noAccount')}
      </p>
      {/* No mail leaves the server, so the way back is a link from the person who runs it. */}
      {password && <p className="mt-2 text-ink-3">{t('auth.signIn.forgot')}</p>}
    </AuthPage>
  );
}
