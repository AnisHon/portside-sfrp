import { useEffect, useState, type ReactNode } from 'react';
import { FolderOpen } from 'lucide-react';
import { useI18n } from '../../i18n';
import { transferRanges } from '../../shared/preferences';
import type { FileOpenPreferences } from '../../shared/types';

export type PreferenceDraft = Required<FileOpenPreferences>;
export type PreferenceSection = 'general' | 'behavior' | 'downloads';

interface Props {
  section: PreferenceSection;
  value: PreferenceDraft;
  update: (patch: Partial<PreferenceDraft>) => void;
  onOpenSafetyStatus: () => void;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-display text-sm font-semibold">{title}</h3>
      <div className="divide-y divide-slate-200 dark:divide-slate-700 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 px-4">
        {children}
      </div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-h-12 flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Toggle({ label, checked, change }: { label: string; checked: boolean; change: (next: boolean) => void }) {
  return (
    <Row label={label}>
      <input type="checkbox" className="size-4 accent-blue-600" checked={checked} onChange={e => change(e.target.checked)} />
    </Row>
  );
}

function Choice<T extends string>({ label, value, options, change }: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  change: (value: T) => void;
}) {
  return (
    <Row label={label}>
      <select className="w-48 max-w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800"
        value={value} onChange={event => change(event.target.value as T)}>
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
      </select>
    </Row>
  );
}

function NumericSetting({ value, min, max, update }: {
  value: number; min: number; max: number; update: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input type="number" className="w-28 rounded border border-slate-300 bg-transparent px-2 py-1"
      min={min} max={max} step={1} value={draft ?? value}
      onChange={e => {
        setDraft(e.target.value);
        const n = e.target.valueAsNumber;
        if (Number.isFinite(n)) update(Math.max(min, Math.min(max, Math.round(n))));
      }}
      onBlur={() => setDraft(null)} />
  );
}

const button = 'rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-50';

function DownloadSettings({ value, update }: Pick<Props, 'value' | 'update'>) {
  const { t } = useI18n();
  const desktop = window.portsideDesktop;
  const [systemPath, setSystemPath] = useState('');
  const [error, setError] = useState(false);
  useEffect(() => {
    desktop?.defaultDownloadFolder().then(setSystemPath).catch(() => setError(true));
  }, [desktop]);

  const chooseFolder = async () => {
    setError(false);
    try {
      const folder = await desktop?.chooseDownloadFolder();
      if (folder) update({ downloadDirectory: folder });
    } catch {
      setError(true);
    }
  };

  if (!desktop) return <p className="text-sm">{t('settingsModal.browserDownloads')}</p>;
  const folder = value.downloadDirectory || systemPath;
  return (
    <Group title={t('settingsModal.downloadLocation')}>
      <div className="space-y-3 py-4">
        <div className="flex items-center gap-2">
          <FolderOpen size={18} className="shrink-0 text-blue-500" />
          <output className="select-text break-all font-mono text-xs" dir="auto">{folder}</output>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={chooseFolder}>{t('settingsModal.chooseFolder')}</button>
          <button type="button" className={button} disabled={!value.downloadDirectory}
            onClick={() => update({ downloadDirectory: '' })}>{t('settingsModal.systemDownloads')}</button>
        </div>
        {error && <p role="alert" className="text-xs text-red-500">{t('settingsModal.folderError')}</p>}
      </div>
      <Toggle label={t('settingsModal.askDownload')} checked={value.askDownloadLocation}
        change={askDownloadLocation => update({ askDownloadLocation })} />
      <Toggle label={t('settingsModal.revealDownload')} checked={value.revealAfterDownload}
        change={revealAfterDownload => update({ revealAfterDownload })} />
      {!value.askDownloadLocation && <p className="py-3 text-xs text-slate-500 dark:text-slate-400">{t('settingsModal.conflictDownload')}</p>}
    </Group>
  );
}

function UpdateSetting({ value, update }: Pick<Props, 'value' | 'update'>) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    void window.portsideDesktop?.runtime().then(info => setEnabled(info.updates)).catch(() => {});
  }, []);
  return enabled ? <Toggle label={t('settingsModal.automaticUpdates')} checked={value.automaticUpdates}
    change={automaticUpdates => update({ automaticUpdates })} /> : null;
}

export function PreferenceSections({ section, value, update, onOpenSafetyStatus }: Props) {
  const { locales, t } = useI18n();
  return (
    <div className="space-y-6 text-slate-900 dark:text-slate-100">
      {section === 'downloads' && <DownloadSettings value={value} update={update} />}
      {section === 'general' && (
        <>
          <Group title={t('settingsModal.generalHeading')}>
            <Choice label={t('settingsModal.languageSectionTitle')} value={value.locale}
              options={locales.map(item => [item.code, item.label] as const)} change={locale => update({ locale })} />
            <Choice label={t('settingsModal.themeTitle')} value={value.theme} change={theme => update({ theme })}
              options={[['system', t('settingsModal.themeSystem')], ['light', t('settingsModal.themeLight')], ['dark', t('settingsModal.themeDark')]]} />
          </Group>
          <Group title={t('settingsModal.workspace')}>
            <UpdateSetting value={value} update={update} />
            {window.portsideDesktop && <Toggle label={t('settingsModal.restoreWorkspace')} checked={value.restoreWorkspace}
              change={restoreWorkspace => update({ restoreWorkspace })} />}
            {(!window.portsideDesktop || !value.restoreWorkspace) && <Toggle label={t('settingsModal.startSplit')}
              checked={value.startSplit} change={startSplit => update({ startSplit })} />}
            <Choice label={t('settingsModal.defaultViewTitle')} value={value.defaultViewMode} change={defaultViewMode => update({ defaultViewMode })}
              options={[['list', t('settingsModal.defaultViewList')], ['grid', t('settingsModal.defaultViewGrid')]]} />
            <Choice label={t('settingsModal.densityTitle')} value={value.rowDensity} change={rowDensity => update({ rowDensity })}
              options={[['comfortable', t('settingsModal.densityComfortable')], ['compact', t('settingsModal.densityCompact')]]} />
            <Toggle label={t('settingsModal.defaultHiddenTitle')} checked={value.defaultShowHidden} change={defaultShowHidden => update({ defaultShowHidden })} />
            <Toggle label={t('settingsModal.foldersFirst')} checked={value.foldersFirst} change={foldersFirst => update({ foldersFirst })} />
          </Group>
          <Group title={t('settingsModal.media')}>
            <Row label={t('settingsModal.mediaVolume')}>
              <span className="flex items-center gap-2">
                <input type="range" min="0" max="100" value={Math.round(value.mediaVolume * 100)}
                  className="accent-blue-600" onChange={e => update({ mediaVolume: e.target.valueAsNumber / 100 })} />
                <output className="w-10 text-right tabular-nums">{Math.round(value.mediaVolume * 100)}%</output>
              </span>
            </Row>
          </Group>
        </>
      )}
      {section === 'behavior' && (
        <>
          <Group title={t('settingsModal.behaviorHeading')}>
            <Choice label={t('settingsModal.springDelayTitle')} value={String(value.springLoadedDelayMs)}
              change={delay => update({ springLoadedDelayMs: Number(delay) })}
              options={[...new Set([0, 500, 800, 1200, value.springLoadedDelayMs])].sort((a, b) => a - b)
                .map(ms => [String(ms), ms ? t('settingsModal.delayMs', { ms }) : t('settingsModal.springDelayOff')] as const)} />
            <Choice label={t('settingsModal.conflictPolicyTitle')} value={value.defaultConflictPolicy}
              change={defaultConflictPolicy => update({ defaultConflictPolicy })}
              options={[['ask', t('settingsModal.conflictAsk')], ['rename', t('settingsModal.conflictRename')],
                ['skip', t('settingsModal.conflictSkip')], ['overwrite', t('settingsModal.conflictOverwrite')]]} />
            <Toggle label={t('settingsModal.expandTransfers')} checked={value.expandTransfers}
              change={expandTransfers => update({ expandTransfers })} />
          </Group>
          <Group title={t('settingsModal.transferEngine')}>
            {(Object.keys(transferRanges) as (keyof typeof transferRanges)[]).map(key => {
              const [min, max] = transferRanges[key];
              return (
                <Row key={key} label={t(`settingsModal.${key}`)}>
                  <NumericSetting min={min} max={max} value={value[key]} update={n => update({ [key]: n })} />
                </Row>
              );
            })}
          </Group>
          <button type="button" className={button} onClick={onOpenSafetyStatus}>{t('settingsModal.openSafetyStatusBtn')}</button>
        </>
      )}
    </div>
  );
}
