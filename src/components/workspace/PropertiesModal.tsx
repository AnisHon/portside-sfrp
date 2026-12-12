import { Calculator, Shield, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useI18n } from '../../i18n';
import type { FileEntry, FileProperties, SafetyPrepareRequest } from '../../shared/types';
import {
  describeFileKind,
  formatBytes,
  formatDateTime,
  modeBitsToOctal,
  octalToModeBits,
} from '../../utils/format';

interface PropertiesModalProps {
  sessionId: string;
  entries: FileEntry[];
  initialTab?: 'info' | 'chmod';
  onClose: () => void;
  onUpdated: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onRequestWriteAuth: (req: SafetyPrepareRequest) => Promise<string | null>;
}

export function PropertiesModal({
  sessionId,
  entries,
  initialTab = 'info',
  onClose,
  onUpdated,
  onNotify,
  onRequestWriteAuth,
}: PropertiesModalProps) {
  const { t } = useI18n();
  const single = entries.length === 1 ? entries[0] : null;
  const [activeTab, setActiveTab] = useState<'info' | 'chmod'>(single ? initialTab : 'chmod');
  const [propsData, setPropsData] = useState<FileProperties | null>(null);
  const [loadingProps, setLoadingProps] = useState(false);
  const [hashing, setHashing] = useState(false);

  const initialOctal = entries[0]?.octal || '0644';
  const [bits, setBits] = useState(() => octalToModeBits(initialOctal));
  const [octalText, setOctalText] = useState(initialOctal);
  const [recursive, setRecursive] = useState(false);
  const [applying, setApplying] = useState(false);

  const hasDirectory = entries.some((e) => e.kind === 'directory');

  useEffect(() => {
    if (!single) return;
    setLoadingProps(true);
    api
      .getProperties(sessionId, single.path, false)
      .then((res) => {
        setPropsData(res);
        setBits(octalToModeBits(res.octal));
        setOctalText(res.octal);
      })
      .catch(() => {})
      .finally(() => setLoadingProps(false));
  }, [sessionId, single?.path]);

  const updateBit = (
    group: 'owner' | 'group' | 'other',
    perm: 'r' | 'w' | 'x',
    checked: boolean
  ) => {
    const next = { ...bits, [group]: { ...bits[group], [perm]: checked } };
    setBits(next);
    setOctalText(modeBitsToOctal(next));
  };

  const updateSpecial = (key: 'suid' | 'sgid' | 'sticky', checked: boolean) => {
    const next = { ...bits, special: { ...bits.special, [key]: checked } };
    setBits(next);
    setOctalText(modeBitsToOctal(next));
  };

  const handleOctalInput = (val: string) => {
    const clean = val.replace(/[^0-7]/g, '').slice(0, 4);
    setOctalText(clean);
    if (clean.length >= 3) {
      setBits(octalToModeBits(clean));
    }
  };

  const handleComputeSha256 = async () => {
    if (!single) return;
    setHashing(true);
    try {
      const res = await api.getProperties(sessionId, single.path, true);
      setPropsData(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('toast.hashFailed'), 'error');
    } finally {
      setHashing(false);
    }
  };

  const handleApplyChmod = async () => {
    setApplying(true);
    try {
      const mode = octalText || '0644';
      const paths = entries.map((e) => e.path);
      const token = await onRequestWriteAuth({
        operation: 'chmod',
        sessionId,
        paths,
        mode,
        recursive,
      });
      if (!token) return;
      await api.chmod(sessionId, paths, mode, recursive, token);
      onNotify(t('toast.permsUpdated', { mode: mode.padStart(4, '0') }));
      onUpdated();
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('toast.permsFailed'), 'error');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[470px] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <Shield size={16} className="text-blue-600 dark:text-blue-400 shrink-0" />
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100 truncate">
              {single ? single.name : t('propertiesModal.batchTitle', { count: entries.length })}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="window-close p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Mode Switcher */}
        {single && (
          <div className="px-5 pt-3">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
              <button
                type="button"
                onClick={() => setActiveTab('info')}
                className={`h-7 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  activeTab === 'info'
                    ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {t('propertiesModal.tabInfo')}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('chmod')}
                className={`h-7 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  activeTab === 'chmod'
                    ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {t('propertiesModal.tabChmod')}
              </button>
            </div>
          </div>
        )}

        <div className="p-5">
          {activeTab === 'info' && single ? (
            <div className="space-y-3 text-xs">
              {loadingProps && !propsData ? (
                <div className="py-8 text-center text-slate-400">{t('propertiesModal.loadingProps')}</div>
              ) : (
                <>
                  <div className="rounded-lg bg-slate-50 dark:bg-[#12151C] border border-slate-200 dark:border-slate-800 divide-y divide-slate-200/80 dark:divide-slate-800">
                    <div className="px-3.5 py-2.5 flex justify-between gap-4">
                      <span className="text-slate-500 shrink-0">{t('propertiesModal.fullPath')}</span>
                      <span className="font-mono text-slate-900 dark:text-slate-100 break-all text-right">
                        {single.path}
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex justify-between gap-4">
                      <span className="text-slate-500 shrink-0">{t('propertiesModal.kind')}</span>
                      <span className="text-slate-900 dark:text-slate-100">
                        {describeFileKind(single, t)} ({single.mimeType})
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex justify-between gap-4">
                      <span className="text-slate-500 shrink-0">{t('propertiesModal.size')}</span>
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {single.kind === 'directory'
                          ? t('propertiesModal.directItems', { count: propsData?.itemCount ?? '—' })
                          : `${formatBytes(single.size)} (${single.size.toLocaleString()} B)`}
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex justify-between gap-4">
                      <span className="text-slate-500 shrink-0">{t('propertiesModal.posixPerms')}</span>
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {single.permissions} ({single.octal})
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex justify-between gap-4">
                      <span className="text-slate-500 shrink-0">{t('propertiesModal.ownerUidGid')}</span>
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {single.uid} : {single.gid}
                      </span>
                    </div>
                    <div className="px-3.5 py-2.5 flex justify-between gap-4">
                      <span className="text-slate-500 shrink-0">{t('propertiesModal.modifiedAt')}</span>
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {formatDateTime(single.mtime)}
                      </span>
                    </div>
                    {single.symlinkTarget && (
                      <div className="px-3.5 py-2.5 flex justify-between gap-4">
                        <span className="text-slate-500 shrink-0">{t('propertiesModal.symlinkTarget')}</span>
                        <span className="font-mono text-slate-900 dark:text-slate-100 break-all text-right">
                          {single.symlinkTarget}
                        </span>
                      </div>
                    )}
                  </div>

                  {single.kind === 'file' && (
                    <div className="pt-1">
                      {propsData?.sha256 ? (
                        <div>
                          <div className="text-slate-500 mb-1">{t('propertiesModal.sha256Label')}</div>
                          <div className="font-mono text-[11px] break-all p-2.5 rounded-md bg-slate-100 dark:bg-[#12151C] text-slate-800 dark:text-slate-200">
                            {propsData.sha256}
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={hashing}
                          onClick={() => void handleComputeSha256()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                        >
                          <Calculator size={13} />
                          {hashing ? t('propertiesModal.computingSha256') : t('propertiesModal.computeSha256Btn')}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            /* Chmod Matrix */
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-[#12151C] text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="text-left font-medium px-3.5 py-2">{t('propertiesModal.permSubject')}</th>
                      <th className="text-center font-medium px-2 py-2">{t('propertiesModal.permRead')}</th>
                      <th className="text-center font-medium px-2 py-2">{t('propertiesModal.permWrite')}</th>
                      <th className="text-center font-medium px-2 py-2">{t('propertiesModal.permExec')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800">
                    {(
                      [
                        { key: 'owner', label: t('propertiesModal.permOwner') },
                        { key: 'group', label: t('propertiesModal.permGroup') },
                        { key: 'other', label: t('propertiesModal.permOther') },
                      ] as const
                    ).map((row) => (
                      <tr key={row.key}>
                        <td className="px-3.5 py-2.5 text-slate-800 dark:text-slate-200 font-medium">
                          {row.label}
                        </td>
                        {(['r', 'w', 'x'] as const).map((perm) => (
                          <td key={perm} className="text-center py-2.5">
                            <input
                              type="checkbox"
                              checked={bits[row.key][perm]}
                              onChange={(e) => updateBit(row.key, perm, e.target.checked)}
                              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bits.special.suid}
                      onChange={(e) => updateSpecial('suid', e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    SUID
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bits.special.sgid}
                      onChange={(e) => updateSpecial('sgid', e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    SGID
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bits.special.sticky}
                      onChange={(e) => updateSpecial('sticky', e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    Sticky
                  </label>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-500">{t('propertiesModal.octalLabel')}</span>
                  <input
                    value={octalText}
                    onChange={(e) => handleOctalInput(e.target.value)}
                    className="w-20 h-8 px-2.5 text-center font-mono tabular-nums text-xs rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              {hasDirectory && (
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={recursive}
                    onChange={(e) => setRecursive(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  {t('propertiesModal.recursiveLabel')}
                </label>
              )}

              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleApplyChmod()}
                  className="px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {applying ? t('propertiesModal.applyingBtn') : t('propertiesModal.applyBtn')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
