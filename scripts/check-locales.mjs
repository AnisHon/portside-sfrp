import { readFileSync, readdirSync } from 'node:fs';
import { deepStrictEqual, ok } from 'node:assert/strict';

const root = new URL('../src/i18n/', import.meta.url);
const read = file => JSON.parse(readFileSync(new URL(file, root), 'utf8'));
const locales = Object.keys(read('languages.json'));
const files = readdirSync(new URL('locales/', root)).filter(file => file.endsWith('.json'));
deepStrictEqual(files.sort(), locales.map(code => code + '.json').sort());

function schema(messages, parent = '') {
  const keys = {};
  for (const [name, value] of Object.entries(messages)) {
    const key = parent + name;
    if (typeof value === 'string') {
      ok(value.trim(), 'Empty translation ' + key);
      keys[key] = (value.match(/\{[\w.]+\}/g) ?? []).sort();
    } else {
      Object.assign(keys, schema(value, key + '.'));
    }
  }
  return keys;
}

const reference = schema(read('locales/en.json'));
for (const code of locales) {
  deepStrictEqual(schema(read('locales/' + code + '.json')), reference);
}
console.log(`Verified ${Object.keys(reference).length} message keys and placeholders in ${locales.length} languages.`);
