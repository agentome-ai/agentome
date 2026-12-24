import type { Messages } from '.';

// Team chat (beta): who answers, what waits, what failed and what the answers cost.
export const chat = {
  'chat.answers': [
    '{lead} answers here. Type @ to write to one agent: it answers itself, even while it works on a task.',
    'Здесь отвечает {lead}. Введите @, чтобы написать одному агенту: он ответит сам, даже если занят задачей.',
  ],
  // To an admin who reads someone else's chat, and cannot write there.
  'chat.answers.read': [
    '{lead} answers here, and an agent named with @ answers itself.',
    'Здесь отвечает {lead}, а агент, названный через @, отвечает сам.',
  ],
  'chat.failed.read': [
    '{name} couldn’t answer. See {why}.',
    'Не удалось получить ответ от {name}. Посмотрите, {why}.',
  ],
  'chat.spent': ['{usd} for answers this month', '{usd} за ответы в этом месяце'],
  'chat.waiting': ['{name} hasn’t read this yet', 'Ещё не прочитано: {name}'],
  'chat.failed': [
    '{name} couldn’t answer. Write again, or see {why}.',
    'Не удалось получить ответ от {name}. Напишите ещё раз или посмотрите, {why}.',
  ],
  'chat.failed.plain': [
    '{name} couldn’t answer. Write again.',
    'Не удалось получить ответ от {name}. Напишите ещё раз.',
  ],
  'chat.stop': ['Stop {name}', 'Остановить: {name}'],
  'chat.stop.failed': ['Couldn’t stop the answer. {why}', 'Не удалось остановить ответ. {why}'],
  'chat.failed.why': ['what went wrong', 'что пошло не так'],
  'chat.first': [
    'Say hello or ask for something. {lead} answers here; work becomes a task the team takes on.',
    'Поздоровайтесь или попросите о чём-нибудь. Здесь отвечает {lead}, а работа становится задачей команды.',
  ],
  'chat.none': [
    'Turn on Team chat on a team’s page. Then write to the team here: its lead or the agent you name answers, and starts a task when there is work.',
    'Включите чат на странице команды. Потом пишите команде здесь: ответит лид или агент, которого вы назовёте, а для работы он заведёт задачу.',
  ],
  'chat.switch': [
    'People write to the team in a chat. {lead} answers, or the agent they name with @, and starts a task when there is work.',
    'Люди пишут команде в чате. Отвечает {lead} или агент, которого назвали через @; для работы он заводит задачу.',
  ],
} satisfies Messages;
