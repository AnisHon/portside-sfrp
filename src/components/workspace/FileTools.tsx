import { useEffect, useRef, useState } from 'react';
import { getParentPath } from '../../utils/format';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import { renamePairs, type Change, type Location, type RenamePair } from '../../shared/fileTools';
import type { FileEntry, SafetyPrepareRequest } from '../../shared/types';

interface Props {
  source: Location;
  target?: Location;
  reverse: boolean;
  selected: string[];
  visibleEntries: () => FileEntry[];
  peerSelection: string[];
  linked: boolean;
  toggleLink: () => void;
  highlight: (map: Map<string, string>) => void;
  authorize: (request: SafetyPrepareRequest) => Promise<string | null>;
  refresh: () => void;
  notify: (message: string, tone?: 'error') => void;
}

type Batch = { sessionId: string; pairs: RenamePair[] };
type Plan = { id: string; changes: Change[]; left: Location; right: Location };

export function FileTools({ source, target, reverse, selected, visibleEntries, peerSelection, linked, toggleLink,
  highlight, authorize, refresh, notify }: Props) {
  const { t } = useI18n();
  const [page, setPage] = useState(0);
  const [moving, setMoving] = useState(false);
  const [plan, setPlan] = useState<Plan>();
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [undo, setUndo] = useState<Batch>();
  const [pattern, setPattern] = useState('{n}-{name}{ext}');
  const [find, setFind] = useState('');
  const [replacement, setReplacement] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  const { sessionId, path } = source;
  function close() {
    setPage(0);
    setPlan(undefined);
    setEntries([]);
    setResult('');
    highlight(new Map());
  }
  useEffect(() => {
    close();
    return () => job.current?.abort();
  }, [sessionId, path, target?.sessionId, target?.path, reverse]);

  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (job.current) return;
    const control = new AbortController();
    job.current = control;
    setBusy(true);
    try {
      await task(control.signal);
    } catch (error) {
      if (!control.signal.aborted) notify(String(error), 'error');
    } finally {
      job.current = null;
      setBusy(false);
    }
  }

  async function compare(signal: AbortSignal) {
    if (!target) return;
    close();
    const left = { sessionId, path };
    const right = { sessionId: target.sessionId, path: target.path };
    const preview = await api.compare(left, right, signal);
    signal.throwIfAborted();
    setPlan({ ...preview, left, right });
    const map = new Map<string, string>();
    for (const change of preview.changes) {
      for (const side of [left, right]) {
        const sep = side.path.includes('\\') ? '\\' : '/';
        const key = side.sessionId + ':' + side.path.replace(/[\\/]$/, '') + sep + change.relative.split('/')[0];
        if (!map.has(key) || change.action === 'conflict') map.set(key, change.action);
      }
    }
    highlight(map);
  }

  const paths = plan?.changes.filter(c => c.action === 'add' || c.action === 'update').map(c => c.source) ?? [];
  async function sync(signal: AbortSignal) {
    if (!plan) return;
    const token = await authorize({ operation: 'copy', sourceSessionId: plan.left.sessionId,
      sessionId: plan.right.sessionId, targetDir: plan.right.path, paths });
    if (!token || signal.aborted) return;
    try {
      await api.sync(plan.id, token, signal);
      notify(t('tools.done'));
    } finally {
      close();
      refresh();
    }
  }

  async function move(batch: Batch, signal: AbortSignal, restoring = false) {
    const token = await authorize({ operation: 'organize', sessionId: batch.sessionId,
      paths: batch.pairs.flatMap(p => [p.from, p.to]) });
    if (!token || signal.aborted) return;
    try {
      setMoving(true);
      const pairs = await api.organize(batch.sessionId, batch.pairs, token);
      setUndo(restoring ? undefined : { sessionId: batch.sessionId, pairs });
      close();
      notify(t('tools.done'));
    } finally {
      setMoving(false);
      refresh();
    }
  }

  async function prepare(signal: AbortSignal, trash: boolean) {
    close();
    const files = new Map(visibleEntries().filter(e => getParentPath(e.path) === path).map(e => [e.path, e]));
    signal.throwIfAborted();
    const items = selected.map(key => files.get(key));
    if (!items.every((e): e is FileEntry => !!e)) throw new Error(t('tools.folderOnly'));
    if (!trash) return setEntries(items);
    const restoring = /[\\/]\.portside-trash[\\/]?$/.test(path);
    if (restoring && items.some(e => !/^\d{13}-./.test(e.name))) throw new Error(t('tools.invalid'));
    const stamp = Date.now();
    const pairs = items.map(({ path, name, size, mtime }) => {
      const parent = path.slice(0, -name.length);
      const sep = parent.endsWith('\\') ? '\\' : '/';
      const to = parent.endsWith(sep + '.portside-trash' + sep) && /^\d{13}-/.test(name)
        ? parent.slice(0, -('.portside-trash'.length + 1)) + name.slice(14)
        : parent + '.portside-trash' + sep + stamp + '-' + name;
      return { from: path, to, size, mtime };
    });
    await move({ sessionId, pairs }, signal);
  }

  const checks = selected.map(path => ({ sessionId, path }));
  if (checks.length === 1 && target && peerSelection.length === 1) {
    checks.push({ sessionId: target.sessionId, path: peerSelection[0] });
  }
  async function checksum(signal: AbortSignal) {
    close();
    const files = await Promise.all(checks.map(c => api.getProperties(c.sessionId, c.path, true, signal)));
    signal.throwIfAborted();
    if (files.some(f => !f.sha256)) throw new Error(t('tools.hashLimit'));
    const summary = files.length === 2 ? t(files[0].sha256 === files[1].sha256 ? 'tools.equal' : 'tools.different') + '\n' : '';
    setResult(summary + files.map(f => f.sha256 + '  ' + f.path).join('\n'));
  }

  let pairs: RenamePair[] = [];
  let invalid = false;
  try {
    pairs = renamePairs(entries, pattern, find, replacement);
    invalid = new Set(pairs.map(p => p.to)).size !== pairs.length;
  } catch { invalid = true; }
  return (
    <section className="file-tools shrink-0 text-xs border-b border-slate-200 dark:border-slate-700 px-3 py-1">
      <div className="flex gap-1 items-center overflow-x-auto whitespace-nowrap">
        {target && <>
          <button disabled={busy} aria-pressed={linked} onClick={toggleLink}>{t('tools.link')}</button>
          <button disabled={busy} onClick={() => run(compare)}>{t('tools.compare')} {reverse ? '←' : '→'}</button>
        </>}
        <button disabled={busy || !selected.length} onClick={() => run(s => prepare(s, false))}>{t('tools.rename')}</button>
        <button disabled={busy || !selected.length} onClick={() => run(s => prepare(s, true))}>
          {t(/[\\/]\.portside-trash[\\/]?$/.test(path) ? 'tools.restore' : 'tools.trash')}
        </button>
        <button disabled={busy || !undo} onClick={() => undo && run(s => move(undo, s, true))}>{t('tools.undo')}</button>
        <button disabled={busy || !checks.length || checks.length > 2} onClick={() => run(checksum)}>SHA-256</button>
        {moving ? '…' : busy ? <button onClick={() => job.current?.abort()}>{t('tools.stop')}</button>
          : (plan || entries.length > 0 || result) && <button onClick={close}>× {t('tools.close')}</button>}
      </div>
      {result && <pre className="overflow-auto select-text p-2">{result}</pre>}
      {plan && <>
        <div className="flex gap-3 items-center">
          <button disabled={busy || !paths.length} onClick={() => run(sync)}>{t('tools.apply')} ({paths.length})</button>
          {plan.changes.length > 100 && <>
            <button disabled={!page} aria-label={t('office.prev')} onClick={() => setPage(page - 1)}>‹</button>
            {page + 1}/{Math.ceil(plan.changes.length / 100)}
            <button disabled={(page + 1) * 100 >= plan.changes.length} aria-label={t('office.next')} onClick={() => setPage(page + 1)}>›</button>
          </>}
          <span className="truncate">{plan.left.path} → {plan.right.path} · {t('tools.keepHint')}</span>
        </div>
        <div key={page} className="max-h-36 overflow-auto select-text">
          {!plan.changes.length && t('tools.equal')}
          {plan.changes.slice(page * 100, page * 100 + 100).map(c => <div key={c.relative} data-difference={c.action} className="px-2 py-0.5">
            {t(`tools.${c.action}`)} · {c.relative}
          </div>)}
        </div>
      </>}
      {!!entries.length && <>
        <div className="flex gap-2 items-center">
          <input aria-label={t('tools.pattern')} title="{n} {name} {ext}" value={pattern} onChange={e => setPattern(e.target.value)} />
          <input placeholder={t('tools.find')} value={find} onChange={e => setFind(e.target.value)} />
          <input placeholder={t('tools.replace')} value={replacement} onChange={e => setReplacement(e.target.value)} />
          <button disabled={busy || invalid || !pairs.length} onClick={() => run(s => move({ sessionId, pairs }, s))}>{t('tools.rename')} ({pairs.length})</button>
        </div>
        <div className="max-h-36 overflow-auto select-text">
          {invalid ? t('tools.invalid') : pairs.map(p => <div key={p.from}>{p.from} → {p.to}</div>)}
        </div>
      </>}
    </section>
  );
}
