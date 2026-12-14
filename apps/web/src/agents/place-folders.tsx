import { useEffect, useState } from 'react';
import { api } from '../api';
import { Button } from '../ui/button';
import * as D from '../ui/dialog';

// The agent's working folders in its owner's place on the server: a folder per repository that
// stays between runs. Shown on the agent's page, where its owner looks when one went wrong.

type PlaceAgents = { available: boolean; place: null | { agents: { id: string }[] } };

export function PlaceFolders(props: { agentId: string; agentName: string }) {
  const { agentId } = props;
  const [shown, setShown] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let live = true;
    api<PlaceAgents>('/api/me/place')
      .then((view) => {
        if (live) setShown(view.place?.agents.some((agent) => agent.id === agentId) ?? false);
      })
      // Without a place there are no folders there to start fresh.
      .catch(() => live && setShown(false));
    return () => {
      live = false;
    };
  }, [agentId]);

  if (!shown) return null;

  const startFresh = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/me/place/folders/${agentId}`, { method: 'DELETE' });
      setAsking(false);
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid max-w-120 gap-1.5">
      <span className="font-medium">Working folders</span>
      <span className="text-small text-ink-3">
        In your place on the server it keeps a folder per repository between runs: its dependencies
        and builds stay. Start them fresh if they went wrong.
      </span>
      <div className="mt-1 flex items-center gap-3">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setDone(false);
            setAsking(true);
          }}
        >
          Start fresh
        </Button>
        {done && (
          <span role="status" className="text-small text-ink-2">
            Its next run clones the repository again.
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="text-small text-failed">
          {error}
        </p>
      )}
      <D.Dialog open={asking} onOpenChange={setAsking}>
        <D.DialogContent>
          <D.DialogTitle>Start {props.agentName}'s folders fresh?</D.DialogTitle>
          <D.DialogDescription>
            Its clones and what it installed or built in your place go. Its next run clones the
            repository again. Its memory and history stay in Agentome.
          </D.DialogDescription>
          <D.DialogFooter>
            <D.DialogClose asChild>
              <Button variant="quiet">Cancel</Button>
            </D.DialogClose>
            <Button variant="danger" disabled={busy} onClick={() => void startFresh()}>
              Start fresh
            </Button>
          </D.DialogFooter>
        </D.DialogContent>
      </D.Dialog>
    </div>
  );
}
