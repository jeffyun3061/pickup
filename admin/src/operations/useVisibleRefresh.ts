import { useCallback, useEffect, useRef } from 'react';

// A write finishing during a read needs one fresh read. Timer ticks never queue work.
export function useVisibleRefresh(load: () => Promise<void>, interval: number) {
  const active = useRef(false);
  const pending = useRef(false);
  const read = useCallback(async (manual = true) => {
    if (active.current) {
      if (manual) pending.current = true;
      return;
    }
    active.current = true;
    try {
      do {
        pending.current = false;
        await load();
      } while (pending.current && !document.hidden);
    } finally {
      active.current = false;
    }
  }, [load]);
  useEffect(() => {
    const poll = () => { if (!document.hidden) void read(false); };
    poll();
    const id = window.setInterval(poll, interval);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', poll);
      pending.current = false;
    };
  }, [read, interval]);
  return read;
}
