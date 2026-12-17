import { useEffect, useRef } from 'react';
import { api } from '../lib/api';

function localDayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Tracks active foreground study duration (pausing when hidden or idle > 60s)
 * and flushes increments to `/api/stats/heartbeat` every 30 seconds and on unmount.
 */
export function useStudyHeartbeat(active: boolean) {
  const lastTickRef = useRef<number>(Date.now());
  const lastActivityRef = useRef<number>(Date.now());
  const accRef = useRef<number>(0);

  useEffect(() => {
    if (!active) return;
    lastTickRef.current = Date.now();
    lastActivityRef.current = Date.now();

    const bumpActivity = () => {
      lastActivityRef.current = Date.now();
    };

    const tick = () => {
      const now = Date.now();
      const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
      const recentlyActive = now - lastActivityRef.current < 60_000;
      if (visible && recentlyActive) {
        accRef.current += Math.min(10_000, now - lastTickRef.current);
      }
      lastTickRef.current = now;
    };

    const flush = () => {
      tick();
      if (accRef.current >= 1000) {
        const delta = accRef.current;
        accRef.current = 0;
        void api.recordHeartbeat(localDayKey(), delta).catch(() => {});
      }
    };

    const onVis = () => {
      if (document.visibilityState === 'hidden') flush();
      else {
        lastTickRef.current = Date.now();
        lastActivityRef.current = Date.now();
      }
    };

    window.addEventListener('pointerdown', bumpActivity);
    window.addEventListener('keydown', bumpActivity);
    document.addEventListener('visibilitychange', onVis);

    const tickTimer = setInterval(tick, 5000);
    const flushTimer = setInterval(flush, 30_000);

    return () => {
      clearInterval(tickTimer);
      clearInterval(flushTimer);
      window.removeEventListener('pointerdown', bumpActivity);
      window.removeEventListener('keydown', bumpActivity);
      document.removeEventListener('visibilitychange', onVis);
      flush();
    };
  }, [active]);
}
