import { type FormEvent, useState } from 'react';
import { useOutletContext } from 'react-router';
import { type ApiError, api, asApiError, fieldErrors } from '../api';
import { type Locale, setLocale, t } from '../i18n';
import { useMe } from '../session';
import type { MoreContext } from '../shell/more-page';
import { frame, PageHeader } from '../shell/page-header';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FormError } from '../ui/field';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Panel, Row } from './panel';
import { TwoStepPanel } from './two-step';

// The person's own account: their name, the email they sign in with, their password and its
// second step. A new email and a new password both ask for the current password (PATCH /api/me
// and better-auth's change-password); a new password signs the person's other devices out. A
// page of its own, in panels as Linear's settings, where it was a dialog.

const say = (error: ApiError) =>
  error.code === 'invalid_password' ? t('settings.wrongPassword') : error.message;

export function AccountPage() {
  const me = useMe();
  const { onAccountSaved } = useOutletContext<MoreContext>();
  return (
    <>
      <PageHeader
        title={t('shell.account')}
        titleIn="bar"
        phoneBack={{ label: t('shell.more'), to: '/more' }}
      />
      <div className={cn('grid gap-8 pt-8 pb-24 max-md:gap-5.5 max-md:pt-3', frame.read)}>
        <Profile name={me.name} email={me.email} onSaved={() => onAccountSaved?.()} />
        <Language locale={me.locale} />
        <Password />
        <TwoStepPanel />
      </div>
    </>
  );
}

function Profile(props: { name: string; email: string; onSaved: () => void }) {
  const [name, setName] = useState(props.name);
  const [email, setEmail] = useState(props.email);
  const [currentPassword, setCurrentPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [saved, setSaved] = useState(false);
  const newEmail = email.trim().toLowerCase() !== props.email.toLowerCase();
  const changed = name.trim() !== props.name || newEmail;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending || !changed) return;
    setPending(true);
    setError(undefined);
    try {
      await api('/api/me', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          ...(newEmail && { email: email.trim(), currentPassword }),
        },
      });
      setCurrentPassword('');
      setSaved(true);
      props.onSaved();
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  const fields = error ? fieldErrors(error) : {};
  return (
    <form onSubmit={(event) => void save(event)} noValidate>
      <Panel
        title={t('settings.profile')}
        footer={
          <>
            {error && Object.keys(fields).length === 0 && <FormError>{say(error)}</FormError>}
            {saved && (
              <p role="status" className="text-ink-2">
                {t('settings.saved')}
              </p>
            )}
            <Button
              type="submit"
              variant="primary"
              disabled={pending || !changed || (newEmail && currentPassword === '')}
            >
              {t(pending ? 'common.saving' : 'settings.saveChanges')}
            </Button>
          </>
        }
      >
        <Row label={t('settings.name')} hint={t('settings.nameHint')} error={fields.name}>
          {(control) => (
            <Input
              {...control}
              autoComplete="name"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setSaved(false);
              }}
            />
          )}
        </Row>
        <Row label={t('auth.field.email')} hint={t('settings.emailHint')} error={fields.email}>
          {(control) => (
            <Input
              {...control}
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setSaved(false);
              }}
            />
          )}
        </Row>
        {newEmail && (
          <Row label={t('settings.currentPassword')} hint={t('settings.currentPasswordHint')}>
            {(control) => (
              <Input
                {...control}
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            )}
          </Row>
        )}
      </Panel>
    </form>
  );
}

// The person's language, theirs on every device: it saves on pick, and the page redraws in it.
// Each language is named in itself, so that someone lost in the other one still finds theirs.
function Language(props: { locale: Locale | null }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();

  async function pick(value: string) {
    const locale = value === 'en' || value === 'ru' ? value : null;
    setPending(true);
    setError(undefined);
    try {
      await api('/api/me', { method: 'PATCH', body: { locale } });
      setLocale(locale);
    } catch (caught) {
      setError(asApiError(caught));
      setPending(false);
    }
  }

  return (
    <Panel title={t('settings.language')} footer={error && <FormError>{error.message}</FormError>}>
      <Row label={t('settings.language.label')} hint={t('settings.language.hint')}>
        {(control) => (
          <Select
            value={props.locale ?? 'browser'}
            onValueChange={(value) => void pick(value)}
            disabled={pending}
          >
            <SelectTrigger {...control}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="browser">{t('settings.language.browser')}</SelectItem>
              <SelectItem value="en">English</SelectItem>
              <SelectItem value="ru">Русский</SelectItem>
            </SelectContent>
          </Select>
        )}
      </Row>
    </Panel>
  );
}

function Password() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [changed, setChanged] = useState(false);

  async function change(event: FormEvent) {
    event.preventDefault();
    if (pending || currentPassword === '' || newPassword.length < 12) return;
    setPending(true);
    setError(undefined);
    setChanged(false);
    try {
      await api('/api/auth/change-password', {
        body: { currentPassword, newPassword, revokeOtherSessions: true },
      });
      setCurrentPassword('');
      setNewPassword('');
      setChanged(true);
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void change(event)} noValidate>
      <Panel
        title={t('auth.field.password')}
        footer={
          <>
            {error && <FormError>{say(error)}</FormError>}
            {changed && (
              <p role="status" className="text-ink-2">
                {t('settings.passwordChanged')}
              </p>
            )}
            <Button
              type="submit"
              variant="primary"
              disabled={pending || currentPassword === '' || newPassword.length < 12}
            >
              {t(pending ? 'settings.changing' : 'settings.changePassword')}
            </Button>
          </>
        }
      >
        <Row label={t('settings.currentPassword')}>
          {(control) => (
            <Input
              {...control}
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          )}
        </Row>
        <Row label={t('auth.field.newPassword')} hint={t('settings.newPasswordHint')}>
          {(control) => (
            <Input
              {...control}
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          )}
        </Row>
      </Panel>
    </form>
  );
}
