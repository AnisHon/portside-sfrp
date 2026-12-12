import { Code2, Download, Eye } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { useI18n } from '../../i18n';
import { CodeViewer } from './CodeViewer';

function MermaidDiagram({ code, darkMode }: { code: string; darkMode: boolean }) {
  const { t } = useI18n();
  const reactId = useId();
  const [svgUrl, setSvgUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    const renderChart = async () => {
      try {
        const { default: mermaid } = await import('mermaid');
        if (!active) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: darkMode ? 'dark' : 'default',
          fontFamily: "'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif",
        });
        const safeId = `mmd-${reactId.replace(/[^a-zA-Z0-9]/g, '')}-${Date.now()}`;
        const { svg } = await mermaid.render(safeId, code);
        if (!active) return;
        const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
        createdUrl = URL.createObjectURL(blob);
        setSvgUrl(createdUrl);
        setError(null);
      } catch (err) {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setSvgUrl(null);
      }
    };

    void renderChart();
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [code, darkMode, reactId]);

  const handleDownloadSvg = () => {
    if (!svgUrl) return;
    const a = document.createElement('a');
    a.href = svgUrl;
    a.download = `diagram-${Date.now()}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="my-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131720] overflow-hidden">
      <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-800 bg-[#F8FAFC] dark:bg-[#10141C] flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
        <span className="font-mono">mermaid</span>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            {showSource ? <Eye size={12} /> : <Code2 size={12} />}
            {showSource ? t('previewModal.viewDiagram') : t('previewModal.viewSource')}
          </button>
          {svgUrl && (
            <button
              type="button"
              onClick={handleDownloadSvg}
              className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
            >
              <Download size={12} />
              {t('previewModal.exportSvg')}
            </button>
          )}
        </div>
      </div>

      {showSource ? (
        <pre className="p-3.5 text-xs font-mono leading-6 text-slate-700 dark:text-slate-300 overflow-x-auto">
          {code}
        </pre>
      ) : error ? (
        <div className="p-4 text-xs space-y-2">
          <div className="text-red-600 dark:text-red-400 font-medium">
            {t('previewModal.mermaidError', { error })}
          </div>
          <pre className="p-3 rounded bg-slate-100 dark:bg-slate-900 font-mono text-[11.5px] overflow-x-auto text-slate-700 dark:text-slate-300">
            {code}
          </pre>
        </div>
      ) : svgUrl ? (
        <div className="p-4 overflow-x-auto flex justify-center">
          <img
            src={svgUrl}
            alt="Mermaid Diagram"
            referrerPolicy="no-referrer"
            className="max-w-full h-auto"
          />
        </div>
      ) : (
        <div className="p-6 text-center text-xs text-slate-400">{t('previewModal.mermaidRendering')}</div>
      )}
    </div>
  );
}

interface MarkdownRendererProps {
  content: string;
  darkMode: boolean;
}

export function MarkdownRenderer({ content, darkMode }: MarkdownRendererProps) {
  return (
    <article className="markdown-body max-w-4xl mx-auto px-7 py-6">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        urlTransform={(url) => {
          const trimmed = url.trim().toLowerCase();
          if (trimmed.startsWith('javascript:') || trimmed.startsWith('vbscript:')) {
            return '';
          }
          return url;
        }}
        components={{
          pre({ children }) {
            return <>{children}</>;
          },
          code({ className, children, ...props }) {
            const match = /language-([a-zA-Z0-9_+-]+)/.exec(className || '');
            const lang = match?.[1]?.toLowerCase();
            const rawText = String(children).replace(/\n$/, '');
            const isBlock = Boolean(match) || rawText.includes('\n');

            if (!isBlock) {
              return (
                <code
                  className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[12.5px] font-mono text-slate-800 dark:text-slate-200"
                  {...props}
                >
                  {children}
                </code>
              );
            }

            if (lang === 'mermaid') {
              return <MermaidDiagram code={rawText} darkMode={darkMode} />;
            }

            return <CodeViewer code={rawText} language={lang} compact />;
          },
          a({ href, children, ...props }) {
            return (
              <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                {children}
              </a>
            );
          },
          img({ src, alt, ...props }) {
            return (
              <img
                src={src}
                alt={alt || ''}
                referrerPolicy="no-referrer"
                className="max-w-full rounded-md border border-slate-200 dark:border-slate-800 my-3"
                {...props}
              />
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </article>
  );
}
