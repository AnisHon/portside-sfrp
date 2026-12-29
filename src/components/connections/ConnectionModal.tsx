import { KeyRound, Lock, Server, ShieldCheck, X } from 'lucide-react';
import React, { useState } from 'react';
import { useI18n } from '../../i18n';
import type { AuthMethod, ConnectionPayload, ConnectionProfile } from '../../shared/types';

interface ConnectionModalProps {
  initialProfile?: ConnectionProfile | null;
  availableKeys: string[];
  sshAgentAvailable: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSaveOnly: (payload: ConnectionPayload) => void;
  onSaveAndConnect: (payload: ConnectionPayload) => void;
}

export function ConnectionModal({
  initialProfile,
  availableKeys,
  sshAgentAvailable,
  busy,
  error,
  onClose,
  onSaveOnly,
  onSaveAndConnect,
}: ConnectionModalProps) {
  const { t } = useI18n();
  const [group, setGroup] = useState(initialProfile?.group ?? '');
  const [favorite, setFavorite] = useState(initialProfile?.favorite ?? false);
  const [name, setName] = useState(initialProfile?.name || '');
  const [host, setHost] = useState(initialProfile?.host || '');
  const [port, setPort] = useState(String(initialProfile?.port ?? 22));
  const [username, setUsername] = useState(initialProfile?.username || 'root');
  const [authMethod, setAuthMethod] = useState<AuthMethod>(initialProfile?.authMethod || 'key');
  const [password, setPassword] = useState('');
  const [identityFile, setIdentityFile] = useState(
    initialProfile?.identityFile || availableKeys[0] || ''
  );
  const [privateKey, setPrivateKey] = useState('');
  const [useInlineKey, setUseInlineKey] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [proxyJump, setProxyJump] = useState(initialProfile?.proxyJump || '');
  const [initialPath, setInitialPath] = useState(initialProfile?.initialPath || '');
  const [forwardAgent, setForwardAgent] = useState(Boolean(initialProfile?.forwardAgent));
  const [saveCredentials, setSaveCredentials] = useState(true);

  const buildPayload = (): ConnectionPayload => ({
    id: initialProfile?.source === 'saved' ? initialProfile.id : undefined,
    group, favorite,
    name: name.trim() || `${username.trim()}@${host.trim()}`,
    host: host.trim(),
    port: Math.min(65535, Math.max(1, parseInt(port, 10) || 22)),
    username: username.trim(),
    authMethod,
    password: password || undefined,
    identityFile: !useInlineKey && identityFile.trim() ? identityFile.trim() : undefined,
    privateKey: useInlineKey && privateKey.trim() ? privateKey.trim() : undefined,
    passphrase: passphrase || undefined,
    proxyJump: proxyJump.trim() || undefined,
    initialPath: initialPath.trim() || undefined,
    forwardAgent,
    saveCredentials,
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim() || !username.trim()) return;
    onSaveAndConnect(buildPayload());
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[540px] rounded-xl bg-white dark:bg-[#191D26] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server size={16} className="text-blue-600 dark:text-blue-400" />
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              {initialProfile?.source === 'saved' ? t('connectionModal.editTitle') : t('connectionModal.newTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="window-close p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/70 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <div className="flex items-center gap-4 text-xs">
            <input className="min-w-0 flex-1 rounded-md border border-slate-300 bg-transparent px-3 py-2" maxLength={64}
              placeholder={t('connectionModal.group')} value={group} onChange={e => setGroup(e.target.value)} />
            <label className="flex items-center gap-2"><input type="checkbox" checked={favorite}
              onChange={e => setFavorite(e.target.checked)} />{t('connectionModal.favorite')}</label>
          </div>
          {/* Connection Name */}
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {t('connectionModal.nameLabel')}
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('connectionModal.namePlaceholder')}
              className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
            />
          </div>

          {/* Host / Port / Username */}
          <div className="grid grid-cols-[1fr_92px] gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {t('connectionModal.hostLabel')}
              </label>
              <input
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder={t('connectionModal.hostPlaceholder')}
                className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {t('connectionModal.portLabel')}
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {t('connectionModal.usernameLabel')}
              </label>
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t('connectionModal.usernamePlaceholder')}
                className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {t('connectionModal.initialPathLabel')}
              </label>
              <input
                value={initialPath}
                onChange={(e) => setInitialPath(e.target.value)}
                placeholder={t('connectionModal.initialPathPlaceholder')}
                className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
              />
            </div>
          </div>

          {/* Auth Method Segmented Control */}
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {t('connectionModal.authMethodLabel')}
            </label>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
              {(
                [
                  { id: 'key', label: t('connectionModal.authKey'), icon: KeyRound },
                  { id: 'password', label: t('connectionModal.authPassword'), icon: Lock },
                  { id: 'agent', label: t('connectionModal.authAgent'), icon: ShieldCheck },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = authMethod === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAuthMethod(item.id)}
                    className={`h-8 rounded-md text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      active
                        ? 'bg-white dark:bg-[#232834] text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <Icon size={13} />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Conditional Auth Inputs */}
          {authMethod === 'password' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                {t('connectionModal.passwordLabel')}
                {initialProfile?.hasSavedPassword && (
                  <span className="ml-2 text-slate-400 font-normal">
                    {t('connectionModal.passwordSavedHint')}
                  </span>
                )}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t('connectionModal.passwordPlaceholder')}
                className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
              />
            </div>
          )}

          {authMethod === 'key' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {t('connectionModal.keySourceLabel')}
                </label>
                <button
                  type="button"
                  onClick={() => setUseInlineKey((v) => !v)}
                  className="text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {useInlineKey ? t('connectionModal.switchToKeyPath') : t('connectionModal.switchToInlineKey')}
                </button>
              </div>

              {useInlineKey ? (
                <textarea
                  rows={4}
                  value={privateKey}
                  onChange={(e) => setPrivateKey(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="w-full p-2.5 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-xs font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
                />
              ) : (
                <div className="space-y-1.5">
                  <input
                    value={identityFile}
                    onChange={(e) => setIdentityFile(e.target.value)}
                    placeholder="~/.ssh/id_ed25519"
                    list="portside-ssh-keys"
                    className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
                  />
                  <datalist id="portside-ssh-keys">
                    {availableKeys.map((k) => (
                      <option key={k} value={k} />
                    ))}
                  </datalist>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('connectionModal.passphraseLabel')}
                </label>
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder={
                    initialProfile?.hasSavedPassphrase
                      ? t('connectionModal.passphraseSavedHint')
                      : t('connectionModal.passphrasePlaceholder')
                  }
                  className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
                />
              </div>
            </div>
          )}

          {authMethod === 'agent' && (
            <div className="px-3.5 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300">
              {sshAgentAvailable ? t('connectionModal.agentAvailable') : t('connectionModal.agentUnavailable')}
            </div>
          )}

          {/* ProxyJump */}
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              {t('connectionModal.proxyJumpLabel')}
            </label>
            <input
              value={proxyJump}
              onChange={(e) => setProxyJump(e.target.value)}
              placeholder={t('connectionModal.proxyJumpPlaceholder')}
              className="w-full h-9 px-3 rounded-md bg-white dark:bg-[#12151C] border border-slate-300 dark:border-slate-700 text-[13px] font-mono text-slate-900 dark:text-slate-100 focus:border-blue-500 outline-none"
            />
          </div>

          {/* Options */}
          <div className="flex flex-wrap items-center gap-5 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={saveCredentials}
                onChange={(e) => setSaveCredentials(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              {t('connectionModal.saveCredsLabel')}
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={forwardAgent}
                onChange={(e) => setForwardAgent(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              {t('connectionModal.forwardAgentLabel')}
            </label>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={busy || !host.trim() || !username.trim()}
              onClick={() => onSaveOnly(buildPayload())}
              className="px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {t('connectionModal.saveOnly')}
            </button>
            <button
              type="submit"
              disabled={busy || !host.trim() || !username.trim()}
              className="px-4 py-2 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              {busy ? t('connectionModal.connectingBtn') : t('connectionModal.saveAndConnect')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
