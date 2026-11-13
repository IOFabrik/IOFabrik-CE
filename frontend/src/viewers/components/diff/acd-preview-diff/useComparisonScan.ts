import { useEffect, useState } from 'react';
import { createComparisonSession, type ComparisonSession, type ComparisonSessionState } from './comparison-session';
import { comparisonItems, type ComparisonDetail } from './comparison-loaders';
import type { CapturedComparison } from './useACDComparison';

interface OwnedScan {
  comparison: CapturedComparison;
  session: ComparisonSession<ComparisonDetail>;
  state: ComparisonSessionState;
}

/** An effect owns the scan, including abandoned renders and StrictMode remounts. */
export function useComparisonScan(comparison?: CapturedComparison) {
  const [owned, setOwned] = useState<OwnedScan>();
  useEffect(() => {
    if (!comparison) return;
    let active = true;
    let session: ComparisonSession<ComparisonDetail> | undefined;
    session = createComparisonSession<ComparisonDetail>(comparisonItems(comparison), {
      signal: comparison.signal, detailLimit: 8, detailByteLimit: 8 * 1024 * 1024,
      onUpdate: state => { if (active && session) setOwned({ comparison, session, state }); },
    });
    setOwned({ comparison, session, state: session.snapshot() });
    void session.start();
    return () => { active = false; session?.stop(); };
  }, [comparison]);
  return owned?.comparison === comparison ? { session: owned?.session, state: owned?.state } : {};
}

/** A selected detail may outlive its cache slot; other full models remain bounded. */
export function useComparisonDetail(session: ComparisonSession<ComparisonDetail> | undefined, id?: string) {
  const [loaded, setLoaded] = useState<{ session: typeof session; id: string; detail?: ComparisonDetail }>();
  useEffect(() => {
    if (!session || !id) return;
    let active = true;
    void session.request(id).then(detail => { if (active) setLoaded({ session, id, detail }); });
    return () => { active = false; };
  }, [session, id]);
  const settled = !!loaded && loaded.session === session && loaded.id === id;
  return { detail: settled ? loaded?.detail : undefined, settled };
}
