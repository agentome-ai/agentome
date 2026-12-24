import { lazy, Suspense, useState } from 'react';
import { AgentSheet } from '../agent-sheet/agent-sheet';
import { frame, PageHeader } from '../shell/page-header';
import { ViewOnly } from '../shell/everyone';
import { t } from '../i18n';
import { AgentTile } from '../ui/tint';
import { cn } from '../ui/cn';
import type { Agent } from './agents-data';
import { sheetOf } from './sheet-of';
import { TransferDialog } from './transfer-dialog';

const Markdown = lazy(() =>
  import('../ui/markdown').then(({ Markdown }) => ({ default: Markdown })),
);

/**
 * Someone else's agent as an admin reads it: its instructions and its sheet, with nothing to
 * edit. Transfer stays, as it is how an agent leaves a person who is away or gone.
 */
export function AgentReading(props: { agent: Agent; onTransferred: () => void }) {
  const { agent } = props;
  const [transferring, setTransferring] = useState(false);
  return (
    <>
      <PageHeader
        titleIn="bar"
        title={agent.name}
        crumbs={[{ label: 'Agents', to: '/agents?who=all' }]}
      />
      <div
        className={cn(
          'grid grid-cols-[minmax(0,1fr)] gap-8 pt-6 pb-24 lg:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[minmax(0,1fr)_380px]',
          frame.wide,
        )}
      >
        <div className="max-w-205 min-w-0">
          <div className="mb-4 flex items-start gap-3.5">
            <AgentTile
              id={agent.id}
              name={agent.name}
              className="mt-0.5 size-11 rounded-xl text-[15px]"
            />
            <div className="min-w-0">
              <h2 className="text-name">{agent.name}</h2>
              <p className="text-read text-ink-2">{agent.roleTitle}</p>
            </div>
          </div>
          <ViewOnly owner={agent.owner} className="mb-8" />
          <section aria-labelledby="reading-instructions">
            <h3 id="reading-instructions" className="mb-3 text-section">
              {t('common.instructions')}
            </h3>
            {agent.instructions.trim() ? (
              <Suspense>
                <Markdown>{agent.instructions}</Markdown>
              </Suspense>
            ) : (
              <p className="text-ink-3">{t('common.instructions.none')}</p>
            )}
          </section>
        </div>
        <AgentSheet
          {...sheetOf(agent)}
          readOnly
          onAction={(action) => action === 'transfer' && setTransferring(true)}
          className="self-start lg:sticky lg:top-[76px] lg:max-h-[calc(100dvh-100px)]"
        />
      </div>
      <TransferDialog
        agent={agent}
        open={transferring}
        onClose={() => setTransferring(false)}
        onCloseAutoFocus={() => undefined}
        onTransferred={() => {
          setTransferring(false);
          props.onTransferred();
        }}
      />
    </>
  );
}
