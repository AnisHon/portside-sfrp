import { ZipArchive } from 'archiver';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, truncate } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import XLSX from '@e965/xlsx';
import { previewFile } from '../server/sessionManager.ts';
import { parseOffice } from '../server/office.ts';
import { resolveEffectiveOpenMode } from '../src/utils/format.ts';

test('Office detection respects explicit overrides and old preferences', () => {
  for (const extension of ['doc', 'DOCX', 'xls', 'xlsx', 'xlsm', 'docm']) {
    const entry = { extension, name: 'example.' + extension };
    assert.equal(resolveEffectiveOpenMode(entry, { extensionMap: {} }), 'office');
    assert.equal(resolveEffectiveOpenMode(entry, { extensionMap: { [extension.toLowerCase()]: 'download' } }), 'download');
  }
});

test('Excel previews preserve visible sheets, formatted values and bounded rows', async () => {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['金额', 0.75]]);
  sheet.B1.z = '0%';
  XLSX.utils.sheet_add_aoa(sheet, [['tail']], { origin: 'A2001' });
  XLSX.utils.book_append_sheet(book, sheet, '明细');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['total']]), 'Summary');
  for (const extension of ['xls', 'xlsx']) {
    const result = await parseOffice(XLSX.write(book, { type: 'buffer', bookType: extension }), extension);
    assert.equal(result.type, 'excel');
    assert.deepEqual(result.sheets.map(s => s.name), ['明细', 'Summary']);
    assert.deepEqual(result.sheets[0].rows[0], ['金额', '75%']);
    assert.ok(result.sheets[0].rows.length <= 2000);
    assert.equal(result.sheets[0].truncated, true);
  }
});

test('Office size policy runs before parsing and corrupt files fail gracefully', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'office-preview-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'example.docx');
  await writeFile(file, 'invalid');
  const result = await previewFile('local', file);
  assert.equal(result.kind, 'office');
  assert.equal(result.editable, false);
  assert.equal(result.office, undefined);
  await truncate(file, 6 * 1024 * 1024);
  assert.equal((await previewFile('local', file)).policy, 'confirm');
  await truncate(file, 21 * 1024 * 1024);
  assert.equal((await previewFile('local', file, 'office', true)).policy, 'reject');
  assert.equal((await previewFile('local', file, 'hex')).kind, 'binary');
});

test('DOCX keeps Chinese text, emphasis and table contents', async () => {
  const zip = new ZipArchive();
  const chunks = [];
  zip.on('data', chunk => chunks.push(chunk));
  zip.append('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    { name: '[Content_Types].xml' });
  zip.append(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>测试标题</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>单元格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body>
  </w:document>`, { name: 'word/document.xml' });
  await zip.finalize();
  const result = await parseOffice(Buffer.concat(chunks), 'docx');
  assert.equal(result.type, 'word');
  assert.match(result.html, /<strong>测试标题<\/strong>/);
  assert.match(result.html, /<table>.*单元格.*<\/table>/);
});
