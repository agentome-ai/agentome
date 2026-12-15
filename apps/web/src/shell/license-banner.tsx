import { Link } from 'react-router';
import { licenseDay, useLicense } from '../admin/license-data';
import { t, tn } from '../i18n';
import { textLink } from '../ui/properties';

/**
 * A line over every page when the license needs someone: in a key's grace,
 * what happens when it ends; over Free without a key, that Agentome is read-only. Nothing on
 * Free or while a key holds.
 */
export function LicenseBanner({ admin }: { admin: boolean }) {
  const { license } = useLicense();
  if (!license || (license.status !== 'grace' && license.status !== 'read_only')) return null;
  const fix = admin ? (
    <Link to="/admin/license" className={textLink}>
      {t(license.status === 'read_only' ? 'shell.license.addOrCut' : 'shell.license.addNew')}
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
      {readOnly ? (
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
