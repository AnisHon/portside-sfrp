import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import { useI18n } from '../../i18n';
import type { OfficePreview, SheetPreview } from '../../shared/office';

const pageSize = 50;

function Spreadsheet({ sheets }: { sheets: SheetPreview[] }) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState(0);
  const sheet = sheets[index];
  const start = page * pageSize;
  const [filter, setFilter] = useState('');
  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return query ? sheet.rows.filter(row => row.some(value => value.toLowerCase().includes(query))) : sheet.rows;
  }, [sheet, filter]);
  const rows = matches.slice(start, start + pageSize);
  const button = 'p-1 rounded hover:bg-blue-100 dark:hover:bg-blue-950 disabled:opacity-30 cursor-pointer';
  return (
    <div className="flex flex-col h-full min-h-0 text-xs bg-white dark:bg-slate-900">
      <div className="flex items-center justify-between gap-2 p-2 border-b border-slate-200 dark:border-slate-700">
        <select aria-label={t('office.sheet')} className="min-w-0 max-w-60 p-1 rounded border border-slate-300 dark:bg-slate-800"
          value={index} onChange={e => { setIndex(Number(e.target.value)); setPage(0); }}>
          {sheets.map((item, i) => <option key={i} value={i}>{item.name}</option>)}
        </select>
        <input className="min-w-0 border rounded px-2 py-1" placeholder={t('tools.filter')} value={filter}
          onChange={e => { setFilter(e.target.value); setPage(0); }} />
        <div className="flex items-center gap-2 tabular-nums shrink-0">
          <button className={button} aria-label={t('office.prev')} disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
          {rows.length ? start + 1 : 0}–{start + rows.length} / {matches.length}
          <button className={button} aria-label={t('office.next')} disabled={start + rows.length >= matches.length} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
        </div>
      </div>
      {sheet.truncated && <p className="p-2 text-amber-700 dark:text-amber-300">{t('office.partial')}</p>}
      <div key={index + '-' + page} className="flex-1 overflow-auto select-text">
        {!rows.length ? <p className="p-5">{t('office.empty')}</p> : (
          <table className="border-separate border-spacing-0 min-w-full text-left">
            <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800">
              <tr><th />{sheet.columns.map(col => <th key={col} className="px-2 py-1 text-center">{col}</th>)}</tr>
            </thead>
            <tbody>{rows.map((row, i) => (
              <tr key={i} className="hover:bg-blue-50 dark:hover:bg-slate-800">
                <th className="sticky left-0 bg-slate-100 dark:bg-slate-800 px-2 py-1 tabular-nums">{start + i + 1}</th>
                {row.map((value, c) => <td key={c} className="border-b border-r border-slate-200 dark:border-slate-700 min-w-24 max-w-80 whitespace-pre-wrap break-words px-2 py-1">{value}</td>)}
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function WordDocument({ html }: { html: string }) {
  const safeHtml = useMemo(() => DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'strong', 'em', 's',
      'sup', 'sub', 'u', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'img', 'blockquote', 'pre', 'code'],
    ALLOWED_ATTR: ['src', 'alt', 'colspan', 'rowspan'],
    ALLOW_DATA_ATTR: false,
  }), [html]);
  return <article className="office-word" dangerouslySetInnerHTML={{ __html: safeHtml }} />;
}

export function OfficeViewer({ data }: { data?: OfficePreview }) {
  const { t } = useI18n();
  if (!data) return <p role="alert" className="m-auto p-6 text-sm text-center">{t('office.failed')}</p>;
  if (data.type === 'excel') return <Spreadsheet sheets={data.sheets} />;
  return (
    <div className="overflow-auto h-full bg-slate-200 dark:bg-slate-950 p-3 select-text">
      <div className="mx-auto bg-white text-slate-900 max-w-[800px] min-h-full p-[6%] shadow-sm text-sm leading-7 break-words">
        {data.type === 'word' ? <WordDocument html={data.html} /> : <div className="whitespace-pre-wrap">{data.text}</div>}
      </div>
    </div>
  );
}
