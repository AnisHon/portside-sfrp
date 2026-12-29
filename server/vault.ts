import { parseProfiles } from '../src/shared/profiles.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConnectionPayload, ConnectionProfile } from '../src/shared/types.ts';

interface StoredConnection extends Omit<ConnectionProfile, 'hasSavedPassword' | 'hasSavedPassphrase' | 'hasSavedPrivateKey'> {
  encryptedPassword?: string;
  encryptedPassphrase?: string;
  encryptedPrivateKey?: string;
}

const CONFIG_DIR = path.join(os.homedir(), '.config', 'portside-sftp');
const CONNECTIONS_FILE = path.join(CONFIG_DIR, 'connections.json');
const KEY_FILE = path.join(CONFIG_DIR, '.vault.key');

let cachedMasterKey: Buffer | null = null;

function ensureConfigDir(): void {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  }
}

export function unlockDesktopVault(hex: string) {
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error('Invalid key');
  cachedMasterKey = Buffer.from(hex, 'hex');
}

function getMasterKey(): Buffer {
  if (cachedMasterKey) return cachedMasterKey;

  const envSecret = process.env.PORTSIDE_VAULT_KEY?.trim();
  if (envSecret && envSecret.length >= 8) {
    cachedMasterKey = crypto.scryptSync(envSecret, 'portside-sftp-vault-v1', 32);
    return cachedMasterKey;
  }

  ensureConfigDir();
  try {
    const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (hex.startsWith('os1:')) throw new Error('请使用已解锁系统钥匙串的桌面端读取凭据');
    if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error('密钥文件损坏，请恢复 .vault.key');
    cachedMasterKey = Buffer.from(hex, 'hex');
    return cachedMasterKey;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }

  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex'), { mode: 0o600, flag: 'wx' });
  try {
    fs.chmodSync(KEY_FILE, 0o600);
  } catch {
    // Ignore on filesystems that don't support chmod
  }
  cachedMasterKey = key;
  return cachedMasterKey;
}

export function encryptSecret(plaintext: string): string {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext?: string): string | undefined {
  if (!ciphertext || !ciphertext.startsWith('v1:')) return undefined;
  const parts = ciphertext.split(':');
  if (parts.length !== 4) return undefined;
  try {
    const key = getMasterKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

const BACKUP = CONNECTIONS_FILE + '.bak';

function readConfig(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return undefined;
  }
}

function parseConfig(raw: string): StoredConnection[] | null {
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data) && data.every(item =>
      item && ['id', 'name', 'host', 'username'].every(k => typeof item[k] === 'string') &&
      Number.isInteger(item.port) && item.port > 0 && item.port <= 65535
    ) ? data : null;
  } catch {
    return null;
  }
}

function atomicWrite(file: string, raw: string) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, raw);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readRawConnections(): StoredConnection[] {
  const raw = readConfig(CONNECTIONS_FILE);
  if (raw !== undefined) {
    const parsed = parseConfig(raw);
    if (parsed) return parsed;
  }
  const backup = readConfig(BACKUP);
  if (raw === undefined && backup === undefined) return [];
  const restored = backup && parseConfig(backup);
  if (!backup || !restored) throw new Error('连接配置损坏，请检查 connections.json 及其 .bak 备份');
  if (raw !== undefined) atomicWrite(CONNECTIONS_FILE + '.corrupt-' + crypto.randomUUID(), raw);
  atomicWrite(CONNECTIONS_FILE, backup);
  return restored;
}

function writeRawConnections(list: StoredConnection[]): void {
  ensureConfigDir();
  const previous = readConfig(CONNECTIONS_FILE);
  if (previous !== undefined && !parseConfig(previous)) throw new Error('连接配置损坏，已停止写入');
  const next = JSON.stringify(list, null, 2);
  if (!parseConfig(next)) throw new Error('连接配置格式错误');
  atomicWrite(BACKUP, previous ?? next);
  atomicWrite(CONNECTIONS_FILE, next);
}

function toPublicProfile(item: StoredConnection): ConnectionProfile {
  return {
    id: item.id,
    name: item.name,
    group: item.group,
    favorite: item.favorite,
    host: item.host,
    port: item.port,
    username: item.username,
    authMethod: item.authMethod,
    identityFile: item.identityFile,
    proxyJump: item.proxyJump,
    initialPath: item.initialPath,
    forwardAgent: item.forwardAgent,
    source: 'saved',
    hasSavedPassword: Boolean(item.encryptedPassword),
    hasSavedPassphrase: Boolean(item.encryptedPassphrase),
    hasSavedPrivateKey: Boolean(item.encryptedPrivateKey),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function listSavedConnections(): ConnectionProfile[] {
  return readRawConnections().map(toPublicProfile);
}

export function getSavedConnectionSecrets(id: string): {
  profile: ConnectionProfile;
  password?: string;
  passphrase?: string;
  privateKey?: string;
} | null {
  const found = readRawConnections().find((c) => c.id === id);
  if (!found) return null;
  return {
    profile: toPublicProfile(found),
    password: decryptSecret(found.encryptedPassword),
    passphrase: decryptSecret(found.encryptedPassphrase),
    privateKey: decryptSecret(found.encryptedPrivateKey),
  };
}

export function saveConnection(payload: ConnectionPayload): ConnectionProfile {
  const list = readRawConnections();
  const now = Date.now();
  const existingIdx = payload.id ? list.findIndex((c) => c.id === payload.id) : -1;
  const existing = existingIdx >= 0 ? list[existingIdx] : undefined;

  const id = existing?.id ?? `conn-${crypto.randomUUID()}`;
  const saveCreds = payload.saveCredentials !== false;

  let encryptedPassword = existing?.encryptedPassword;
  if (payload.clearSavedPassword) {
    encryptedPassword = undefined;
  } else if (saveCreds && payload.password) {
    encryptedPassword = encryptSecret(payload.password);
  }

  let encryptedPassphrase = existing?.encryptedPassphrase;
  if (payload.clearSavedPassphrase) {
    encryptedPassphrase = undefined;
  } else if (saveCreds && payload.passphrase) {
    encryptedPassphrase = encryptSecret(payload.passphrase);
  }

  let encryptedPrivateKey = existing?.encryptedPrivateKey;
  if (saveCreds && payload.privateKey && payload.privateKey.trim().length > 0) {
    encryptedPrivateKey = encryptSecret(payload.privateKey.trim());
  }

  const record: StoredConnection = {
    id,
    group: typeof payload.group === 'string' ? payload.group.trim().slice(0, 64) : existing?.group,
    favorite: typeof payload.favorite === 'boolean' ? payload.favorite : existing?.favorite,
    name: payload.name.trim() || `${payload.username}@${payload.host}`,
    host: payload.host.trim(),
    port: Number.isInteger(payload.port) && payload.port >= 1 && payload.port <= 65535 ? payload.port : 22,
    username: payload.username.trim(),
    authMethod: payload.authMethod || 'auto',
    identityFile: payload.identityFile?.trim() || undefined,
    proxyJump: payload.proxyJump?.trim() || undefined,
    initialPath: payload.initialPath?.trim() || undefined,
    forwardAgent: Boolean(payload.forwardAgent),
    source: 'saved',
    encryptedPassword,
    encryptedPassphrase,
    encryptedPrivateKey,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (existingIdx >= 0) {
    list[existingIdx] = record;
  } else {
    list.unshift(record);
  }
  writeRawConnections(list);
  return toPublicProfile(record);
}

export function deleteSavedConnection(id: string): boolean {
  const list = readRawConnections();
  const next = list.filter((c) => c.id !== id);
  if (next.length === list.length) return false;
  writeRawConnections(next);
  return true;
}

export function importProfiles(raw: unknown) {
  const incoming = parseProfiles(raw);
  const list = readRawConnections();
  const count = list.length;
  for (const item of incoming) {
    if (list.some(p => p.host === item.host && p.port === item.port && p.username === item.username && p.name === item.name)) continue;
    list.push({ ...item, id: 'conn-' + crypto.randomUUID(), source: 'saved', createdAt: Date.now(), updatedAt: Date.now() });
  }
  if (list.length > count) writeRawConnections(list);
  return list.map(toPublicProfile);
}
