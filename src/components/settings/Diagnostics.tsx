import type { RuntimeInfo } from '../../../electron/preload';
import { useHostWindow } from '../common/NativeWindow';
import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { timings } from '../../utils/diagnostics';

export function Diagnostics() {
  const { t } = useI18n();
  const host = useHostWindow();
  const [runtime, setRuntime] = useState<RuntimeInfo>();
  const [report, setReport] = useState('');
  const [message, setMessage] = useState('');
  async function refresh() {
    setMessage('');
    const info = await window.portsideDesktop?.runtime().catch(() => undefined);
    setRuntime(info);
    setReport(JSON.stringify({ runtime: info, timings: timings() }, null, 2));
  }
  useEffect(() => { void refresh(); }, []);

  const button = 'rounded border border-slate-300 dark:border-slate-600 px-3 py-1.5';
  return (
    <section className="space-y-3 text-xs">
      <h3 className="font-semibold text-sm">{t('settingsModal.diagnostics')}</h3>
      {runtime && <p>Portside {runtime.version} · {runtime.platform} {runtime.arch} · Electron {runtime.electron}</p>}
      {runtime?.translated && <p className="text-amber-700 dark:text-amber-300">{t('settingsModal.rosetta')}</p>}
      <p>{t('settingsModal.diagnosticInfo')}</p>
      <div className="flex gap-2 items-center">
        <button className={button} onClick={refresh}>{t('settingsModal.refreshReport')}</button>
        <button className={button} disabled={!report} onClick={async () => {
          try {
            await host.navigator.clipboard.writeText(report);
            setMessage(t('settingsModal.reportCopied'));
          } catch {
            setMessage(t('settingsModal.copyManually'));
          }
        }}>{t('settingsModal.copyReport')}</button>
        <span role="status">{message}</span>
      </div>
      <pre className="select-text whitespace-pre-wrap rounded bg-slate-100 dark:bg-slate-800 p-3">{report}</pre>
    </section>
  );
}
