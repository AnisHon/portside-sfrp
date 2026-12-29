import { useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import { delimited } from '../../shared/delimited';
import { OfficeViewer } from './OfficeViewer';

export function DataPreview({ text, ext, name, children }: {
  text: string; ext: string; name: string; children: React.ReactNode;
}) {
  const { t } = useI18n();
  const [raw, setRaw] = useState(ext === 'json');
  const sheet = useMemo(() => ext === 'json' ? null : delimited(text, ext === 'csv' ? ',' : '\t', name), [text, ext, name]);
  const pretty = useMemo(() => {
    if (ext !== 'json' || raw) return null;
    try {
      // Preserve numeric literals beyond JS integer precision and duplicate keys.
      JSON.parse(text);
      let depth = 0;
      const newline = () => '\n' + '  '.repeat(Math.min(depth, 48));
      return text.replace(/"(?:[^"\\]|\\.)*"|\s+|[{}[\],:]/g, token => {
        if (token.startsWith('"')) return token;
        if (token === ':') return ': ';
        if (token === ',') return ',' + newline();
        if (token === '{' || token === '[') { depth++; return token + newline(); }
        if (token === '}' || token === ']') { depth--; return newline() + token; }
        return '';
      });
    } catch { return null; }
  }, [text, ext, raw]);
  return <div className="flex flex-col h-full">
    <button className="self-start text-blue-500 text-xs px-3 py-1" onClick={() => setRaw(!raw)}>
      {t(raw ? (sheet ? 'tools.table' : 'tools.pretty') : 'tools.raw')}
    </button>
    <div className="min-h-0 flex-1">
      {raw ? children : sheet ? <OfficeViewer data={{ type: 'excel', sheets: [sheet] }} />
        : pretty ? <pre className="overflow-auto h-full text-xs p-3 select-text">{pretty}</pre> : children}
    </div>
  </div>;
}

export function PdfPreview({ url, name }: { url?: string; name: string }) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  return <div className="flex flex-col h-full">
    <div className="text-xs p-1 flex gap-3">
      <label>{t('tools.page')} <input type="number" min={1} className="w-20" value={page}
        onChange={e => setPage(Math.max(1, Math.floor(Number(e.target.value))))} /></label>
      <select value={zoom} onChange={e => setZoom(Number(e.target.value))}>
        {[50, 75, 100, 125, 150, 200].map(n => <option value={n} key={n}>{n}%</option>)}
      </select>
    </div>
    <iframe key={page + '-' + zoom} src={url + '#page=' + page + '&zoom=' + zoom} title={name} className="w-full flex-1 border-0" />
  </div>;
}
