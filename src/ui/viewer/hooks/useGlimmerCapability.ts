import { useEffect, useState } from 'react';

/**
 * Which viewer this page is: Glimmer project memory (contract #5) or the legacy Memory viewer.
 *
 * - `unknown`: the probe is still in flight. The root App renders a neutral loading skeleton and mounts
 *   neither subtree, so no legacy hook (SSE, settings, pagination, memory search) runs and no legacy
 *   fetch starts while the answer is undecided.
 * - `glimmer`: `/api/health` advertised `capabilities.glimmerProjectMemory === true` (set at boot from
 *   the Glimmer flag; probing it must not create the Glimmer DB/dir — backend unit 28 owns that pin).
 * - `legacy`: the capability is false/absent, or the probe failed/timed out. Failure falls back to the
 *   legacy viewer byte-identically: a worker that predates the capability (or is briefly unreachable
 *   at page load) keeps showing Memory exactly as before this split.
 */
export type GlimmerCapability = 'unknown' | 'legacy' | 'glimmer';

const PROBE_TIMEOUT_MS = 2000;

export function useGlimmerCapability(): GlimmerCapability {
  const [capability, setCapability] = useState<GlimmerCapability>('unknown');
  useEffect(() => {
    let disposed = false;
    let settled = false;
    const controller = new AbortController();
    const settle = (value: Exclude<GlimmerCapability, 'unknown'>) => {
      if (disposed || settled) return;
      settled = true;
      setCapability(value);
    };
    const timeout = window.setTimeout(() => {
      // A probe that never answers must not hold the viewer on the skeleton: fall back to legacy.
      settle('legacy');
      controller.abort();
    }, PROBE_TIMEOUT_MS);
    fetch('/api/health', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok || response.status === 503 ? response.json() : null)
      .then((info: { capabilities?: { glimmerProjectMemory?: unknown } } | null) => {
        settle(info?.capabilities?.glimmerProjectMemory === true ? 'glimmer' : 'legacy');
      })
      .catch(() => settle('legacy'))
      .finally(() => window.clearTimeout(timeout));
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  return capability;
}
