import { createContext, Suspense, useContext, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n';
import { recordDuration } from '../../utils/diagnostics';
import { windowSizes, type WindowKind } from '../../shared/windows';

const WindowContext = createContext<Window>(window);
export const useHostWindow = () => useContext(WindowContext);

interface Props {
  kind: WindowKind;
  title: string;
  focusRequest?: number;
  onDismiss?: () => void;
  children: ReactElement<{ onClose?: () => void; onCancel?: () => void }>;
}

// A same-origin portal keeps React state and callbacks in the workspace while
// the OS owns the child window's frame, focus, resizing and minimization.
export function NativeWindow({ kind, title, focusRequest, onDismiss, children }: Props) {
  const { t } = useI18n();
  const desktop = window.portsideDesktop;
  const [name] = useState(() => desktop ? `portside-${kind}-${crypto.randomUUID()}` : '');
  const [host, setHost] = useState<Window | null>(desktop ? null : window);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss ?? children.props.onClose ?? children.props.onCancel;

  useLayoutEffect(() => {
    if (!desktop) return;
    const [width, height] = windowSizes[kind];
    const started = performance.now();
    const child = window.open('about:blank', name, `width=${width},height=${height}`);
    if (!child) {
      setHost(window);
      return;
    }
    if (kind === 'settings') recordDuration('settingsWindowOpen', performance.now() - started);
    const doc = child.document;
    const base = doc.createElement('base');
    base.href = document.baseURI;
    doc.head.append(base);
    document.head.querySelectorAll('style,link[rel="stylesheet"]').forEach(node => {
      doc.head.append(node.cloneNode(true));
    });
    doc.body.dataset.native = kind;
    const syncTheme = () => {
      doc.documentElement.className = document.documentElement.className;
      doc.documentElement.lang = document.documentElement.lang;
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'lang'] });
    const unsubscribe = desktop.onWindowClosed(closed => {
      if (closed === name) dismiss.current?.();
    });
    setHost(child);
    return () => {
      unsubscribe();
      observer.disconnect();
      if (!child.closed) child.close();
    };
  }, [desktop, kind, name]);

  useLayoutEffect(() => {
    if (host && host !== window && !host.closed) host.document.title = title;
  }, [host, title]);

  useLayoutEffect(() => {
    if (focusRequest) desktop?.focusWindow(name);
  }, [desktop, focusRequest, name]);

  if (!host) return null;
  const content = (
    <Suspense fallback={<div className="fixed inset-0 z-50 grid place-items-center bg-white dark:bg-slate-900 dark:text-white">{t('common.loading')}</div>}>
      {children}
    </Suspense>
  );
  if (host === window) return content;
  if (host.closed) return null;
  return createPortal(
    <WindowContext.Provider value={host}>
      <div className="native-content">{content}</div>
    </WindowContext.Provider>,
    host.document.body
  );
}
