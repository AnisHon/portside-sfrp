// Keep only aggregate durations. Never retain event targets, paths or URLs.
type Metric = 'mainWindowClick' | 'mainWindowLongTask' | 'settingsWindowOpen' | 'settingsMount' | 'directoryRead' | 'directorySort';
const samples = new Map<Metric, number[]>();

export function recordDuration(metric: Metric, ms: number) {
  const values = samples.get(metric) ?? [];
  if (values.length === 100) values.shift();
  values.push(ms);
  samples.set(metric, values);
}

export function observeInteractions() {
  if (typeof PerformanceObserver === 'undefined') return;
  for (const type of ['event', 'longtask']) {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (type === 'longtask') recordDuration('mainWindowLongTask', entry.duration);
        else if (entry.name === 'click') recordDuration('mainWindowClick', entry.duration);
      }
    });
    observer.observe(type === 'event' ? { type, durationThreshold: 16 } as PerformanceObserverInit : { type });
  }
}

export function timings() {
  return Object.fromEntries(Array.from(samples, ([name, values]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const percentile = (p: number) => Math.round(sorted[Math.ceil(sorted.length * p) - 1] * 10) / 10;
    return [name, { count: sorted.length, medianMs: percentile(0.5), p95Ms: percentile(0.95), maxMs: percentile(1) }];
  }));
}
