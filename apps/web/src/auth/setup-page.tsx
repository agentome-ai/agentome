import { type FormEvent, useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { askTrial, CheckField } from '../admin/trial';
import { api, asApiError, fieldErrors } from '../api';
import { t } from '../i18n';
import { Button } from '../ui/button';
import { Field, FormError, PasswordInput } from '../ui/field';
import { Input } from '../ui/input';
import { AuthPage, looksLikeEmail, useFocusFirstError } from './auth-page';

type Errors = Partial<
  Record<'code' | 'orgName' | 'name' | 'email' | 'password' | 'confirm', string>
>;

/** Also used by the invitation page: the rule the server applies to every password. */
export const passwordError = (password: string) =>
  password.length < 12 ? t('auth.password.short') : undefined;

export function SetupPage() {
  const navigate = useNavigate();
  const [completed, setCompleted] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [trial, setTrial] = useState(true);
  const [news, setNews] = useState(false);
  const formRef = useFocusFirstError(errors);

  // The form shows at once; an installation that is already set up goes on to the app.
  // If the check fails, submitting the form tells why.
  useEffect(() => {
    api<{ completed: boolean }>('/api/setup').then(
      (setup) => setCompleted(setup.completed),
      () => setCompleted(false),
    );
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key));
    const admin = {
      name: value('name').trim(),
      email: value('email').trim(),
      password: value('password'),
    };
    const invalid: Errors = {
      code: value('code').trim() ? undefined : t('auth.setup.codeMissing'),
      orgName: value('orgName').trim() ? undefined : t('auth.setup.orgMissing'),
      name: admin.name ? undefined : t('auth.field.nameMissing'),
      email: looksLikeEmail(admin.email) ? undefined : t('auth.field.emailInvalid'),
      password: passwordError(admin.password),
      confirm: value('confirm') === admin.password ? undefined : t('auth.password.mismatch'),
    };
    setErrors(invalid);
    setFormError(undefined);
    if (Object.values(invalid).some(Boolean)) return;
    setPending(true);
    try {
      const orgName = value('orgName').trim();
      const done = await api<{ installationId: string }>('/api/setup', {
        body: { code: value('code').trim(), orgName, admin },
      });
      if (trial) {
        // Not reaching agentome.ai does not hold the setup up: Admin → License asks again.
        await askTrial({
          email: admin.email,
          company: orgName,
          installation: done.installationId,
          consent: news,
        }).catch(() => undefined);
      }
      navigate('/', { replace: true });
    } catch (caught) {
      const error = asApiError(caught);
      if (error.code === 'setup_completed') return navigate('/login', { replace: true });
      setErrors(fieldErrors(error));
      if (error.code !== 'validation_failed') setFormError(error.message);
      setPending(false);
    }
  }

  // The app's root sends a person who is not signed in on to sign-in, and keeps one who is.
  if (completed) return <Navigate to="/" replace />;
  return (
    <AuthPage title={t('auth.setup.title')} description={t('auth.setup.description')}>
      <form ref={formRef} noValidate onSubmit={submit} className="grid gap-8">
        {/* Whoever reaches the server first must not become its admin: the code is in its log. */}
        <Field label={t('auth.setup.code')} hint={t('auth.setup.codeHint')} error={errors.code}>
          {(control) => <Input {...control} name="code" autoComplete="off" spellCheck={false} />}
        </Field>
        {/* One field needs no heading of its own: "Company" over "Company name" says it twice. */}
        <Field label={t('auth.setup.org')} error={errors.orgName}>
          {(control) => <Input {...control} name="orgName" autoComplete="organization" />}
        </Field>
        <fieldset className="grid gap-4">
          <legend className="mb-4 text-section">{t('auth.setup.admin')}</legend>
          <Field label={t('auth.field.yourName')} error={errors.name}>
            {(control) => <Input {...control} name="name" autoComplete="name" />}
          </Field>
          <Field label={t('auth.field.email')} error={errors.email}>
            {(control) => <Input {...control} name="email" type="email" autoComplete="email" />}
          </Field>
          <Field
            label={t('auth.field.password')}
            hint={t('auth.password.hint')}
            error={errors.password}
          >
            {(control) => (
              <PasswordInput {...control} name="password" autoComplete="new-password" />
            )}
          </Field>
          <Field label={t('auth.field.confirm')} error={errors.confirm}>
            {(control) => <PasswordInput {...control} name="confirm" autoComplete="new-password" />}
          </Field>
        </fieldset>
        <div className="grid gap-3">
          <CheckField
            label={t('auth.setup.trial')}
            hint={t('auth.setup.trialHint')}
            checked={trial}
            onChange={setTrial}
          />
          {trial && (
            <CheckField
              label={t('admin.trial.news')}
              hint={t('admin.trial.newsHint')}
              checked={news}
              onChange={setNews}
            />
          )}
        </div>
        <div className="grid gap-4">
          {formError && <FormError>{formError}</FormError>}
          <Button type="submit" variant="primary" disabled={pending} className="w-full">
            {t(pending ? 'auth.setup.creating' : 'auth.setup.create')}
          </Button>
        </div>
      </form>
    </AuthPage>
  );
}
