import type { Messages } from '.';

// The pages before the shell: sign-in, its second step, the setup, an invitation and a new password.
export const auth = {
  'auth.error.wrongPassword': [
    'The email or password is wrong. Check both, then try again.',
    'Неверный email или пароль. Проверьте оба поля и попробуйте ещё раз.',
  ],
  'auth.error.rateLimited': [
    'Too many attempts. Wait 10 seconds, then try again.',
    'Слишком много попыток. Подождите 10 секунд и попробуйте ещё раз.',
  ],
  'auth.error.code': [
    'That code is wrong or has expired. Enter the one your app shows now.',
    'Код неверный или устарел. Введите тот, что приложение показывает сейчас.',
  ],
  'auth.error.backupCode': [
    'That backup code is wrong or was used already.',
    'Резервный код неверный или уже использован.',
  ],
  'auth.error.locked': [
    'Too many wrong codes. Wait 15 minutes, then sign in again.',
    'Слишком много неверных кодов. Подождите 15 минут и войдите снова.',
  ],
  'auth.error.waitedTooLong': [
    'This sign-in waited too long. Sign in again.',
    'Вход ждал слишком долго. Войдите снова.',
  ],
  'auth.error.tooManyCodes': [
    'Too many wrong codes for this sign-in. Sign in again.',
    'Слишком много неверных кодов для этого входа. Войдите снова.',
  ],
  'auth.keycloak.disabled': [
    'This account is disabled. Ask an admin to enable it.',
    'Этот аккаунт отключён. Попросите администратора включить его.',
  ],
  'auth.keycloak.denied': [
    'Keycloak did not let you in. Ask your Keycloak admin for access.',
    'Keycloak не пустил вас. Попросите доступ у администратора Keycloak.',
  ],
  'auth.keycloak.noGroup': [
    'Your Keycloak account is in no group that may use Agentome. Ask your Keycloak admin for access.',
    'Ваш аккаунт Keycloak не входит ни в одну группу с доступом к Agentome. Попросите доступ у администратора Keycloak.',
  ],
  'auth.keycloak.notLinked': [
    'An account with your email exists, but its address was never confirmed. Sign in with your password, or ask an admin.',
    'Аккаунт с вашим email уже есть, но его адрес не подтверждён. Войдите по паролю или обратитесь к администратору.',
  ],
  'auth.keycloak.failed': [
    "Signing in with Keycloak didn't work ({code}). Try again, or sign in with your password.",
    'Войти через Keycloak не получилось ({code}). Попробуйте ещё раз или войдите по паролю.',
  ],
  'auth.field.emailInvalid': [
    'Enter an email address like ann@example.com.',
    'Введите email вида ann@example.com.',
  ],
  'auth.field.passwordMissing': ['Enter your password.', 'Введите пароль.'],
  'auth.code.missingBackup': ['Enter a backup code.', 'Введите резервный код.'],
  'auth.code.missing': ['Enter the code.', 'Введите код.'],
  'auth.code.title': ['Enter your code', 'Введите код'],
  'auth.code.backupHint': [
    'Enter one of the backup codes you saved. Each works once.',
    'Введите один из сохранённых резервных кодов. Каждый срабатывает один раз.',
  ],
  'auth.code.appHint': [
    'Open your authenticator app and enter the code it shows for Agentome.',
    'Откройте приложение-аутентификатор и введите код, который оно показывает для Agentome.',
  ],
  'auth.code.backupLabel': ['Backup code', 'Резервный код'],
  'auth.code.label': ['Code', 'Код'],
  'auth.checking': ['Checking…', 'Проверяем…'],
  'auth.signIn': ['Sign in', 'Войти'],
  'auth.code.useApp': ['Use the app instead', 'Ввести код из приложения'],
  'auth.code.useBackup': ['Use a backup code', 'Ввести резервный код'],
  'auth.back': ['Back', 'Назад'],
  'auth.signIn.title': ['Sign in to Agentome', 'Вход в Agentome'],
  'auth.signIn.keycloak': ['Sign in with Keycloak', 'Войти через Keycloak'],
  'auth.signIn.orPassword': ['or with a password', 'или по паролю'],
  'auth.signIn.keycloakOnly': [
    'This Agentome signs people in through Keycloak only, and its license does not cover Keycloak now. Whoever runs it can turn password sign-in back on.',
    'Этот Agentome пускает только через Keycloak, а лицензия сейчас Keycloak не покрывает. Тот, кто его обслуживает, может снова включить вход по паролю.',
  ],
  'auth.signIn.passwordChanged': [
    'Your password is changed. Sign in with the new one.',
    'Пароль изменён. Войдите с новым.',
  ],
  'auth.field.email': ['Email', 'Email'],
  'auth.field.password': ['Password', 'Пароль'],
  'auth.signingIn': ['Signing in…', 'Входим…'],
  'auth.signIn.noAccountKeycloak': [
    'No account yet? Sign in with Keycloak: it makes one if you have access.',
    'Ещё нет аккаунта? Войдите через Keycloak: он создаст аккаунт, если у вас есть доступ.',
  ],
  'auth.signIn.noAccount': [
    'No account yet? Ask an admin for an invitation.',
    'Ещё нет аккаунта? Попросите приглашение у администратора.',
  ],
  'auth.signIn.forgot': [
    'Forgot your password? Whoever runs your Agentome can give you a link for a new one.',
    'Забыли пароль? Тот, кто обслуживает ваш Agentome, может дать ссылку для нового.',
  ],
  'auth.password.short': ['Use at least 12 characters.', 'Не меньше 12 символов.'],
  'auth.setup.codeMissing': ['Enter the setup code.', 'Введите код установки.'],
  'auth.setup.orgMissing': ['Enter the name of your company.', 'Введите название компании.'],
  'auth.field.nameMissing': ['Enter your name.', 'Введите своё имя.'],
  'auth.password.mismatch': ["The passwords don't match.", 'Пароли не совпадают.'],
  'auth.setup.title': ['Set up Agentome', 'Настройка Agentome'],
  'auth.setup.description': [
    "Name your company and create the first administrator account. You'll invite everyone else after this.",
    'Назовите компанию и создайте первый аккаунт администратора. Остальных вы пригласите после этого.',
  ],
  'auth.setup.code': ['Setup code', 'Код установки'],
  'auth.setup.codeHint': [
    "The installer printed it. It is also in the server's log: docker compose logs app.",
    'Его вывел установщик. Он есть и в журнале сервера: docker compose logs app.',
  ],
  'auth.setup.org': ['Company name', 'Название компании'],
  'auth.setup.admin': ['Administrator', 'Администратор'],
  'auth.field.yourName': ['Your name', 'Ваше имя'],
  'auth.password.hint': ['At least 12 characters.', 'Не меньше 12 символов.'],
  'auth.field.confirm': ['Confirm password', 'Повторите пароль'],
  'auth.setup.creating': ['Creating the account…', 'Создаём аккаунт…'],
  'auth.setup.create': ['Create the administrator account', 'Создать аккаунт администратора'],
  'auth.setup.trial': [
    'Email me a 30-day trial key of Enterprise',
    'Прислать пробный ключ Enterprise на 30 дней',
  ],
  'auth.setup.trialHint': [
    'Agents on the server, monthly budgets, Keycloak and more than 5 agents. Without it Agentome is Free.',
    'Агенты на сервере, месячные бюджеты, Keycloak и больше 5 агентов. Без него Agentome работает на Free.',
  ],
  'auth.password.length': ['Use from 12 to 128 characters.', 'От 12 до 128 символов.'],
  'auth.reset.spent': ["This link doesn't work any more", 'Эта ссылка больше не работает'],
  'auth.reset.spentText': [
    'A link for a new password works once, for an hour. Ask whoever runs your Agentome for a new one.',
    'Ссылка для нового пароля срабатывает один раз и действует час. Попросите новую у того, кто обслуживает ваш Agentome.',
  ],
  'auth.reset.title': ['Set a new password', 'Новый пароль'],
  'auth.reset.description': [
    'It replaces the one you forgot, signs you out everywhere else and revokes your API tokens.',
    'Он заменит забытый, завершит все остальные сеансы и отзовёт ваши API-токены.',
  ],
  'auth.field.newPassword': ['New password', 'Новый пароль'],
  'common.saving': ['Saving…', 'Сохраняем…'],
  'auth.reset.submit': ['Set the password', 'Сохранить пароль'],
  'auth.invite.unknown': [
    "This invitation link doesn't work",
    'Эта ссылка-приглашение не работает',
  ],
  'auth.invite.unknownText': [
    'Check that you copied the whole link, or ask an admin for a new one.',
    'Проверьте, что скопировали ссылку целиком, или попросите новую у администратора.',
  ],
  'auth.invite.expired': ['This invitation has expired', 'Срок приглашения истёк'],
  'auth.invite.askNew': [
    'Ask the admin who invited you for a new link.',
    'Попросите новую ссылку у администратора, который вас пригласил.',
  ],
  'auth.invite.revoked': ['This invitation was revoked', 'Приглашение отозвано'],
  'auth.invite.accepted': ['This invitation was already used', 'Приглашение уже использовано'],
  'auth.invite.acceptedText': [
    'Sign in with the account it created.',
    'Войдите в аккаунт, который по нему создан.',
  ],
  'auth.invite.checkFailed': ["Couldn't check the invitation", 'Не удалось проверить приглашение'],
  'auth.invite.title': ['Join Agentome', 'Присоединиться к Agentome'],
  'auth.invite.checking': ['Checking the invitation…', 'Проверяем приглашение…'],
  'auth.invite.bound': [
    'The invitation is for this address.',
    'Приглашение выписано на этот адрес.',
  ],
  'auth.invite.create': ['Create account', 'Создать аккаунт'],
  'auth.invite.haveAccount': ['Already have an account?', 'Уже есть аккаунт?'],
  'auth.invite.byAdmin': [
    '{who} invited you to join {org} as an admin.',
    '{who} приглашает вас в {org} как администратора.',
  ],
  'auth.invite.byMember': [
    '{who} invited you to join {org} as a member.',
    '{who} приглашает вас в {org} как участника.',
  ],
  'auth.invite.asAdmin': ["You're invited as an admin.", 'Вас приглашают как администратора.'],
  'auth.invite.asMember': ["You're invited as a member.", 'Вас приглашают как участника.'],
  'auth.twoStep.title': ['Set up two-step sign-in', 'Настройте двухэтапный вход'],
  'auth.twoStep.description': [
    'Admins sign in with a code from an authenticator app as well as their password. Confirm your password to start.',
    'Администраторы входят не только по паролю, но и с кодом из приложения-аутентификатора. Чтобы начать, подтвердите пароль.',
  ],
} as const satisfies Messages;
