// Coalesce bursts without losing changes that arrive during an active read.
export function createRefreshQueue(refresh: (silent: boolean) => Promise<void>, delay = 100) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let pending = false;
  let foreground = false;
  function schedule() {
    pending = true;
    if (reading || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run(!foreground);
    }, delay);
  }
  async function run(silent = true) {
    if (!silent) foreground = true;
    if (reading) {
      pending = true;
      return;
    }
    cancel();
    reading = true;
    try {
      await refresh(silent);
    } finally {
      reading = false;
      if (pending) schedule();
    }
  }
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    pending = false;
    foreground = false;
  }
  return { schedule, run, cancel };
}
