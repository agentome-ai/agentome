import type { Messages } from '.';

// What every page uses: errors, dates, times, and the shared controls.
export const common = {
  'common.error.network': [
    "Couldn't reach the server. Check your connection, then try again.",
    'Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз.',
  ],
  'common.error.status': [
    'The server answered {status}. Try again in a minute.',
    'Сервер ответил {status}. Попробуйте ещё раз через минуту.',
  ],
  'common.months': [
    'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec',
    'янв фев мар апр мая июн июл авг сен окт ноя дек',
  ],
  'common.short.minutes': ['{n}m', '{n} мин'],
  'common.short.hours': ['{n}h', '{n} ч'],
  'common.short.days': ['{n}d', '{n} д'],
  'common.ago.now': ['just now', 'только что'],
  'common.ago.minutes': ['{n} min ago', '{n} мин назад'],
  'common.ago.hours': ['{n} h ago', '{n} ч назад'],
  'common.calendar.months': [
    'January February March April May June July August September October November December',
    'Январь Февраль Март Апрель Май Июнь Июль Август Сентябрь Октябрь Ноябрь Декабрь',
  ],
  // A day's month: 21 October, 21 октября.
  'common.calendar.monthsOf': [
    'January February March April May June July August September October November December',
    'января февраля марта апреля мая июня июля августа сентября октября ноября декабря',
  ],
  'common.calendar.weekdays': [
    'Monday Tuesday Wednesday Thursday Friday Saturday Sunday',
    'Понедельник Вторник Среда Четверг Пятница Суббота Воскресенье',
  ],
  'common.calendar.weekdaysShort': ['Mo Tu We Th Fr Sa Su', 'Пн Вт Ср Чт Пт Сб Вс'],
  'common.calendar.previous': ['Previous month', 'Предыдущий месяц'],
  'common.calendar.next': ['Next month', 'Следующий месяц'],
  'common.status.queued': ['Queued', 'В очереди'],
  'common.status.running': ['Running', 'Выполняется'],
  'common.status.waitingApproval': ['Waiting approval', 'Ждёт согласования'],
  'common.status.done': ['Done', 'Готово'],
  'common.status.failed': ['Failed', 'Ошибка'],
  'common.status.cancelled': ['Cancelled', 'Отменён'],
  'common.deny': ['Deny', 'Отклонить'],
  'common.approve': ['Approve', 'Одобрить'],
  'common.retry': ['Retry', 'Повторить'],
  'common.copied': ['Copied', 'Скопировано'],
  'common.password.show': ['Show', 'Показать'],
  'common.password.hide': ['Hide', 'Скрыть'],
  'common.password.showLabel': ['Show password', 'Показать пароль'],
  'common.password.hideLabel': ['Hide password', 'Скрыть пароль'],
  'common.changes': ['Changes', 'Изменения'],
  'common.editThing': ['Edit {thing}', 'Изменить: {thing}'],
  'common.actionsFor': ['Actions for {what}', 'Действия: {what}'],
  'common.loading': ['Loading', 'Загрузка'],
  'common.whose': ['Whose work to show', 'Чью работу показать'],
  'common.whose.mine': ['Mine', 'Мои'],
  'common.whose.everyone': ["Everyone's", 'Все'],
  'common.viewOnly': [
    'This belongs to {name}. As an admin you can read it, but only {name} can change it.',
    'Владелец: {name}. Как администратор вы можете это читать, но менять может только владелец.',
  ],
  'common.instructions': ['Instructions', 'Инструкции'],
  'common.instructions.none': ['No instructions yet.', 'Инструкций пока нет.'],
} as const satisfies Messages;
