export const isDatabase = (ext: string) => /^(sqlite3?|db)$/i.test(ext);
export const officeExtensions = ['doc', 'docx', 'xls', 'xlsx', 'xlsm', 'docm'];
export const isOffice = (extension: string) => officeExtensions.includes(extension.toLowerCase());

export interface SheetPreview {
  name: string;
  columns: string[];
  rows: string[][];
  truncated: boolean;
}

export type OfficePreview =
  | { type: 'word'; html: string }
  | { type: 'text'; text: string }
  | { type: 'excel'; sheets: SheetPreview[] };
