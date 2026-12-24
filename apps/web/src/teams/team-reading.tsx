import { Link } from 'react-router';
import { frame, PageHeader } from '../shell/page-header';
import { ViewOnly } from '../shell/everyone';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Row } from '../ui/list-row';
import { Section } from '../ui/section';
import { AgentTile } from '../ui/tint';
import { modeLabel, type TeamSummary } from './teams-data';

/** Someone else's team as an admin reads it: its lead, members and steps, with nothing to edit. */
export function TeamReading({ team }: { team: TeamSummary }) {
  const nameOf = (id: string) => team.members.find((member) => member.id === id)?.name ?? '';
  const row = (agent: TeamSummary['lead'], tag?: string) => (
    <Row
      key={agent.id}
      lead={<AgentTile id={agent.id} name={agent.name} />}
      name={
        <Link to={`/agents/${agent.id}`} className="truncate font-medium">
          {agent.name}
        </Link>
      }
      detail={agent.roleTitle}
      tag={tag}
      what={agent.name}
    />
  );
  return (
    <>
      <PageHeader
        title={team.name}
        crumbs={[{ label: 'Teams', to: `/teams?who=all&team=${team.id}` }]}
        actions={
          team.chatEnabled && (
            <Button asChild>
              <Link to={`/chat/${team.id}`}>Open the chat</Link>
            </Button>
          )
        }
      />
      <div className={cn(frame.wide, 'grid grid-cols-[minmax(0,1fr)] gap-9 pt-1.5 pb-24')}>
        <ViewOnly owner={team.owner} />
        <Section title="Agents" count={team.members.length + 1} empty="" isEmpty={false}>
          <ul aria-label="Agents" className="-mt-2 grid grid-cols-[minmax(0,1fr)]">
            {row(team.lead, 'Lead')}
            {team.members.map((member) => row(member))}
          </ul>
        </Section>
        <Section title="Order" empty="" isEmpty={false}>
          {team.mode === 'auto' ? (
            <p className="text-read text-ink-2">{modeLabel.auto}.</p>
          ) : (
            <ol aria-label="Steps" className="grid list-decimal gap-2 pl-5 text-read">
              {team.steps.map((step, index) => (
                <li key={index}>
                  {step.agents.map(nameOf).join(', ')}
                  {step.note && <span className="block text-ink-2">Done when: {step.note}</span>}
                </li>
              ))}
            </ol>
          )}
        </Section>
      </div>
    </>
  );
}
