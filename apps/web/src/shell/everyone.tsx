import { Eye } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { t } from '../i18n';
import { useMe } from '../session';
import { cn } from '../ui/cn';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';

// An admin sees everyone's agents, teams, tasks and runs, and changes only their own. The lists
// open on the admin's own work; the switch is in the address, so a reload or a link keeps it.

const PARAM = 'who';
// What a list was narrowed to by id: another list may not have it.
const NARROWED = ['agent', 'team', 'project', 'task'];

/** Whether the list shows everyone's work: an admin's choice, never a member's. */
export function useEveryone(): boolean {
  const [params] = useSearchParams();
  return useMe().role === 'admin' && params.get(PARAM) === 'all';
}

/** Mine or everyone's, first among a list's filters; nothing for a member. */
export function EveryoneSwitch({ className }: { className?: string }) {
  const everyone = useEveryone();
  const [, setParams] = useSearchParams();
  if (useMe().role !== 'admin') return null;
  return (
    <Tabs
      value={everyone ? 'all' : 'mine'}
      onValueChange={(value) =>
        setParams(
          (was) => {
            const next = new URLSearchParams(was);
            for (const key of NARROWED) next.delete(key);
            if (value === 'all') next.set(PARAM, 'all');
            else next.delete(PARAM);
            return next;
          },
          { replace: true },
        )
      }
      className={className}
    >
      <TabsList aria-label={t('common.whose')}>
        {/* The list below is the page's own, no tab panel: there is no id to point at. */}
        <TabsTrigger value="mine" aria-controls={undefined}>
          {t('common.whose.mine')}
        </TabsTrigger>
        <TabsTrigger value="all" aria-controls={undefined}>
          {t('common.whose.everyone')}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

/** Over someone else's work: whose it is, and why nothing on the page changes it. */
export function ViewOnly({ owner, className }: { owner: { name: string }; className?: string }) {
  return (
    <p className={cn('flex items-start gap-2 text-ink-2', className)}>
      <Eye aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ink-3" />
      <span>{t('common.viewOnly', { name: owner.name })}</span>
    </p>
  );
}
