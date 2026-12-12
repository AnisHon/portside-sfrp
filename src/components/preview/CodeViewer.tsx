import hljs from 'highlight.js/lib/common';
import cmake from 'highlight.js/lib/languages/cmake';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import dos from 'highlight.js/lib/languages/dos';
import elixir from 'highlight.js/lib/languages/elixir';
import groovy from 'highlight.js/lib/languages/groovy';
import latex from 'highlight.js/lib/languages/latex';
import nginx from 'highlight.js/lib/languages/nginx';
import nix from 'highlight.js/lib/languages/nix';
import powershell from 'highlight.js/lib/languages/powershell';
import properties from 'highlight.js/lib/languages/properties';
import protobuf from 'highlight.js/lib/languages/protobuf';
import scala from 'highlight.js/lib/languages/scala';
import { Check, Copy, Loader2, WrapText } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { formatBytes } from '../../utils/format';

hljs.registerLanguage('cmake', cmake);
hljs.registerLanguage('dart', dart);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('dos', dos);
hljs.registerLanguage('elixir', elixir);
hljs.registerLanguage('groovy', groovy);
hljs.registerLanguage('latex', latex);
hljs.registerLanguage('nginx', nginx);
hljs.registerLanguage('nix', nix);
hljs.registerLanguage('powershell', powershell);
hljs.registerLanguage('properties', properties);
hljs.registerLanguage('protobuf', protobuf);
hljs.registerLanguage('scala', scala);

/**
 * Safely converts highlight.js HTML output into React elements without dangerouslySetInnerHTML.
 * Only allows <span class="hljs-..."> nodes and plain text nodes.
 */
function parseHljsHtmlToReact(html: string): React.ReactNode[] {
  if (typeof DOMParser === 'undefined') return [html];
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return [html];

  let keySeq = 0;
  const walk = (node: Node): React.ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent;
    }
    if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName.toLowerCase() === 'span') {
      const el = node as Element;
      const rawClass = el.getAttribute('class') || '';
      const safeClass = rawClass
        .split(/\s+/)
        .filter((cls) => /^hljs[a-zA-Z0-9_-]*$/.test(cls))
        .join(' ');
      const children = Array.from(el.childNodes).map(walk);
      return (
        <span key={keySeq++} className={safeClass || undefined}>
          {children}
        </span>
      );
    }
    return Array.from(node.childNodes).map(walk);
  };

  return Array.from(root.childNodes).map(walk);
}

function splitHighlightedHtmlLines(html: string): string[] {
  const raw = html.split('\n');
  const out: string[] = [];
  let openStack: string[] = [];

  for (const line of raw) {
    const prefix = openStack.join('');
    const tagRegex = /<span class="[^"]*">|<\/span>/g;
    let match: RegExpExecArray | null;
    const nextStack = [...openStack];
    while ((match = tagRegex.exec(line)) !== null) {
      if (match[0] === '</span>') {
        nextStack.pop();
      } else {
        nextStack.push(match[0]);
      }
    }
    const suffix = '</span>'.repeat(nextStack.length);
    out.push(prefix + line + suffix);
    openStack = nextStack;
  }

  return out;
}

function resolveValidLang(language?: string): string | undefined {
  if (!language) return undefined;
  const clean = language.trim().toLowerCase();
  return hljs.getLanguage(clean) ? clean : undefined;
}

export function highlightLines(code: string, language?: string): { lines: React.ReactNode[][]; detectedLang: string } {
  const rawLines = code.replace(/\r\n/g, '\n').split('\n');
  const validLang = resolveValidLang(language);

  if (code.length <= 250_000) {
    try {
      const result = validLang
        ? hljs.highlight(code, { language: validLang, ignoreIllegals: true })
        : hljs.highlightAuto(code);
      const detectedLang = validLang || result.language || 'plaintext';
      const htmlLines = splitHighlightedHtmlLines(result.value);
      return {
        lines: htmlLines.map((lineHtml) => parseHljsHtmlToReact(lineHtml)),
        detectedLang,
      };
    } catch {
      // Fallback to plain lines
    }
  }

  return {
    lines: rawLines.map((line) => [line]),
    detectedLang: validLang || 'plaintext',
  };
}

interface CodeViewerProps {
  code: string;
  language?: string;
  compact?: boolean;
  showLineNumbers?: boolean;
  chunked?: boolean;
  loadedBytes?: number;
  totalBytes?: number;
  chunkSize?: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

const LINE_HEIGHT = 24;
const OVERSCAN_LINES = 24;

export function CodeViewer({
  code,
  language,
  compact = false,
  showLineNumbers = true,
  chunked = false,
  loadedBytes,
  totalBytes,
  chunkSize = 256 * 1024,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: CodeViewerProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const rawLines = useMemo(() => code.replace(/\r\n/g, '\n').split('\n'), [code]);
  const validLang = useMemo(() => resolveValidLang(language), [language]);
  const useVirtualizedLargeMode = !compact && !wrap && (chunked || code.length > 250_000 || rawLines.length > 1500);

  // Full highlighting for normal/small files
  const fullHighlighted = useMemo(() => {
    if (useVirtualizedLargeMode) return null;
    return highlightLines(code, language);
  }, [useVirtualizedLargeMode, code, language]);

  const detectedLang = fullHighlighted?.detectedLang || validLang || 'plaintext';
  const totalLines = fullHighlighted ? fullHighlighted.lines.length : rawLines.length;

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((items) => {
      for (const item of items) {
        setViewportHeight(item.contentRect.height);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Virtualized window slice for large / chunked files
  const startLine = useVirtualizedLargeMode
    ? Math.max(0, Math.floor(scrollTop / LINE_HEIGHT) - OVERSCAN_LINES)
    : 0;
  const endLine = useVirtualizedLargeMode
    ? Math.min(totalLines, Math.ceil((scrollTop + viewportHeight) / LINE_HEIGHT) + OVERSCAN_LINES)
    : totalLines;

  // Highlight ONLY the visible window in virtualized large mode (fast 60fps even for multi-MB files)
  const visibleVirtualizedNodes = useMemo(() => {
    if (!useVirtualizedLargeMode) return null;
    const slice = rawLines.slice(startLine, endLine);
    if (!validLang) {
      return slice.map((line) => [line] as React.ReactNode[]);
    }
    try {
      const joined = slice.join('\n');
      const result = hljs.highlight(joined, { language: validLang, ignoreIllegals: true });
      const htmlLines = splitHighlightedHtmlLines(result.value);
      return htmlLines.map((lineHtml) => parseHljsHtmlToReact(lineHtml));
    } catch {
      return slice.map((line) => [line] as React.ReactNode[]);
    }
  }, [useVirtualizedLargeMode, rawLines, startLine, endLine, validLang]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (useVirtualizedLargeMode) {
      setScrollTop(el.scrollTop);
    }
    if (hasMore && !loadingMore && onLoadMore) {
      const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (remaining < 360) {
        onLoadMore();
      }
    }
  };

  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  if (compact) {
    const lines = fullHighlighted ? fullHighlighted.lines : rawLines.map((l) => [l]);
    return (
      <div className="my-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#0F131A] overflow-hidden">
        <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span className="font-mono">{detectedLang}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setWrap((w) => !w)}
              className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
              title={t('previewModal.autoWrap')}
            >
              <WrapText size={12} />
              {wrap ? t('previewModal.noWrap') : t('previewModal.wrap')}
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              {copied ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
              {copied ? t('common.copied') : t('common.copy')}
            </button>
          </div>
        </div>
        <pre className="p-3 overflow-x-auto font-mono text-[12.5px] leading-6 hljs">
          {lines.map((nodes, i) => (
            <div key={i} className="flex">
              {showLineNumbers && (
                <span className="w-9 shrink-0 select-none text-right pr-3 text-slate-400 dark:text-slate-600 tabular-nums">
                  {i + 1}
                </span>
              )}
              <code className={wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'}>
                {nodes.length > 0 ? nodes : ' '}
              </code>
            </div>
          ))}
        </pre>
      </div>
    );
  }

  const pct =
    totalBytes && totalBytes > 0 && loadedBytes !== undefined
      ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
      : 100;

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-[#F4F6F9] dark:bg-[#141821] flex items-center justify-between text-[11.5px] text-slate-500 dark:text-slate-400 shrink-0">
        <div className="flex items-center gap-2 font-mono tabular-nums">
          <span>{t('previewModal.codeLinesCount', { lang: detectedLang, count: totalLines })}</span>
          {chunked && totalBytes !== undefined && loadedBytes !== undefined && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-blue-600 dark:text-blue-400">
                {t('previewModal.chunkLoadedProgress', {
                  loaded: formatBytes(loadedBytes),
                  total: formatBytes(totalBytes),
                  pct,
                })}
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            className={`inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer ${
              wrap ? 'text-blue-600 dark:text-blue-400 font-medium' : ''
            }`}
          >
            <WrapText size={12.5} />
            {t('previewModal.autoWrap')}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            {copied ? <Check size={12.5} className="text-emerald-600" /> : <Copy size={12.5} />}
            {copied ? t('previewModal.copiedAll') : t('previewModal.copyAll')}
          </button>
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto p-4 bg-white dark:bg-[#11141B]"
      >
        <pre className="font-mono text-[12.5px] leading-6 hljs">
          {useVirtualizedLargeMode && visibleVirtualizedNodes ? (
            <>
              {startLine > 0 && <div style={{ height: startLine * LINE_HEIGHT }} />}
              {visibleVirtualizedNodes.map((nodes, offsetIdx) => {
                const lineIndex = startLine + offsetIdx;
                return (
                  <div
                    key={lineIndex}
                    style={{ height: LINE_HEIGHT }}
                    className="flex hover:bg-slate-100/70 dark:hover:bg-slate-800/40 rounded-xs"
                  >
                    {showLineNumbers && (
                      <span className="w-14 shrink-0 select-none text-right pr-3.5 text-slate-400 dark:text-slate-600 tabular-nums">
                        {lineIndex + 1}
                      </span>
                    )}
                    <code className="whitespace-pre flex-1">{nodes.length > 0 ? nodes : ' '}</code>
                  </div>
                );
              })}
              {endLine < totalLines && (
                <div style={{ height: (totalLines - endLine) * LINE_HEIGHT }} />
              )}
            </>
          ) : (
            (fullHighlighted ? fullHighlighted.lines : rawLines.map((l) => [l])).map((nodes, i) => (
              <div
                key={i}
                className="flex hover:bg-slate-100/70 dark:hover:bg-slate-800/40 rounded-xs"
              >
                {showLineNumbers && (
                  <span className="w-12 shrink-0 select-none text-right pr-3.5 text-slate-400 dark:text-slate-600 tabular-nums">
                    {i + 1}
                  </span>
                )}
                <code className={wrap ? 'whitespace-pre-wrap break-all flex-1' : 'whitespace-pre flex-1'}>
                  {nodes.length > 0 ? nodes : ' '}
                </code>
              </div>
            ))
          )}
        </pre>

        {/* Scroll-to-load footer */}
        {chunked && (
          <div className="mt-4 pt-3 pb-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-center gap-3 text-xs text-slate-500 dark:text-slate-400">
            {loadingMore ? (
              <span className="inline-flex items-center gap-2 text-blue-600 dark:text-blue-400">
                <Loader2 size={14} className="animate-spin" />
                {t('previewModal.loadingNextChunk')}
              </span>
            ) : hasMore && onLoadMore ? (
              <button
                type="button"
                onClick={onLoadMore}
                className="px-3.5 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium cursor-pointer"
              >
                {t('previewModal.loadMoreChunkBtn', { size: formatBytes(chunkSize) })}
              </button>
            ) : (
              totalBytes !== undefined && (
                <span>{t('previewModal.allChunksLoaded', { total: formatBytes(totalBytes) })}</span>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}
