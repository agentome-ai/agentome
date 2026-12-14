import { Link } from 'react-router';
import { licenseDay, useLicense } from '../admin/license-data';
import { t, tn } from '../i18n';
import { textLink } from '../ui/properties';

/**
 * A line over every page when the license needs someone: on a trial or in a key's grace,
 * when it ends and what happens then; over Free without a key, that Agentome is read-only.
 * Nothing on Free or while a bought key holds.
 */
export function LicenseBanner({ admin }: { admin: boolean }) {
  const { license } = useLicense();
  if (!license) return null;
  const onTrial = license.trial && license.status === 'valid';
  if (!onTrial && license.status !== 'grace' && license.status !== 'read_only') return null;
  const fix = admin ? (
    <Link to="/admin/license" className={textLink}>
      {t(
        license.status === 'read_only'
          ? 'shell.license.addOrCut'
          : onTrial
            ? 'shell.license.add'
            : 'shell.license.addNew',
      )}
    </Link>
  ) : (
    t('shell.license.askAdmin')
  );
  const readOnly = license.status === 'read_only';
  return (
    <p
      role="status"
      className={
        readOnly
          ? 'border-b border-line bg-raised px-6 py-2.5 text-small text-ink max-md:px-4'
          : 'border-b border-line bg-raised px-6 py-2.5 text-small text-ink-2 max-md:px-4'
      }
    >
      <span
        aria-hidden="true"
        className={`mr-2 inline-block size-1.5 -translate-y-px rounded-full ${readOnly ? 'bg-failed' : 'bg-waiting'}`}
      />
      {onTrial ? (
        <>
          {tn(license.over.length > 0 ? 'shell.license.trialOver' : 'shell.license.trial', {
            ends: licenseDay(license.expiresAt ?? ''),
          })}{' '}
          {fix}
        </>
      ) : readOnly ? (
        <>
          <b className="font-medium">{t('shell.license.readOnly')}</b>{' '}
          {t('shell.license.readOnlyText')} {fix}
        </>
      ) : (
        <>
          {tn(license.over.length > 0 ? 'shell.license.graceOver' : 'shell.license.grace', {
            ended: licenseDay(license.expiresAt ?? ''),
            on: licenseDay(license.graceEndsAt ?? ''),
          })}{' '}
          {fix}
        </>
      )}
    </p>
  );
}
