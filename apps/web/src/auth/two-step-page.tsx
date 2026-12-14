import { useNavigate } from 'react-router';
import { api } from '../api';
import { t } from '../i18n';
import { TwoStepSetup } from '../settings/two-step';
import { Button } from '../ui/button';
import { AuthPage } from './auth-page';

// Where an admin who signs in with a password lands until they set up the second step: the
// server answers two_factor_required to everything else they ask.
export function TwoStepPage() {
  const navigate = useNavigate();
  return (
    <AuthPage title={t('auth.twoStep.title')} description={t('auth.twoStep.description')}>
      <TwoStepSetup onDone={() => navigate('/', { replace: true })} />
      <Button
        variant="quiet"
        className="mt-6"
        onClick={() =>
          void api('/api/auth/sign-out', { body: {} }).finally(() =>
            navigate('/login', { replace: true }),
          )
        }
      >
        {t('shell.signOut')}
      </Button>
    </AuthPage>
  );
}
