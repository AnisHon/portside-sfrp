import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConnectionProfile } from '../src/shared/types.ts';

interface RawHostBlock {
  patterns: string[];
  options: Record<string, string[]>;
}

export function expandTilde(filePath: string): string {
  if (!filePath) return filePath;
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexStr = '^' + escaped.replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
  return new RegExp(regexStr, 'i');
}

function matchesHostPatterns(hostAlias: string, patterns: string[]): boolean {
  let matchedPositive = false;
  for (const pat of patterns) {
    if (pat.startsWith('!')) {
      const negRegex = wildcardToRegex(pat.slice(1));
      if (negRegex.test(hostAlias)) return false;
    } else {
      const posRegex = wildcardToRegex(pat);
      if (posRegex.test(hostAlias)) matchedPositive = true;
    }
  }
  return matchedPositive;
}

function parseConfigFile(filePath: string, visited: Set<string>, depth = 0): RawHostBlock[] {
  if (depth > 5) return [];
  const resolved = path.resolve(expandTilde(filePath));
  if (visited.has(resolved) || !fs.existsSync(resolved)) return [];
  visited.add(resolved);

  let content: string;
  try {
    content = fs.readFileSync(resolved, 'utf8');
  } catch {
    return [];
  }

  const blocks: RawHostBlock[] = [];
  let current: RawHostBlock = { patterns: ['*'], options: {} };
  blocks.push(current);

  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    // Split keyword and value (OpenSSH allows whitespace or '=')
    const match = line.match(/^([A-Za-z0-9]+)(?:\s*=\s*|\s+)(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    let val = match[2].trim();

    // Strip inline comments not inside quotes
    if (!val.startsWith('"')) {
      const hashIdx = val.indexOf(' #');
      if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
    }
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
    }

    if (key === 'include') {
      const includeParts = val.split(/\s+/);
      for (const inc of includeParts) {
        const baseDir = path.dirname(resolved);
        const target = inc.startsWith('/') || inc.startsWith('~')
          ? expandTilde(inc)
          : path.join(baseDir, inc);
        // Support simple wildcard like config.d/*
        if (target.includes('*')) {
          const dir = path.dirname(target);
          const filePat = path.basename(target);
          if (fs.existsSync(dir)) {
            const regex = wildcardToRegex(filePat);
            for (const entry of fs.readdirSync(dir)) {
              if (regex.test(entry)) {
                blocks.push(...parseConfigFile(path.join(dir, entry), visited, depth + 1));
              }
            }
          }
        } else {
          blocks.push(...parseConfigFile(target, visited, depth + 1));
        }
      }
      continue;
    }

    if (key === 'host') {
      const patterns = val.split(/\s+/).filter(Boolean);
      current = { patterns, options: {} };
      blocks.push(current);
      continue;
    }

    if (key === 'match') {
      // Stop applying subsequent directives to the previous Host block
      current = { patterns: [], options: {} };
      continue;
    }

    if (!current.options[key]) {
      current.options[key] = [];
    }
    current.options[key].push(val);
  }

  return blocks;
}

export function getSshConfigPath(): string {
  return path.join(os.homedir(), '.ssh', 'config');
}

export function listAvailableSshKeys(): string[] {
  const sshDir = path.join(os.homedir(), '.ssh');
  if (!fs.existsSync(sshDir)) return [];
  try {
    const entries = fs.readdirSync(sshDir);
    const keys: string[] = [];
    for (const name of entries) {
      if (
        name.endsWith('.pub') ||
        name === 'config' ||
        name === 'known_hosts' ||
        name === 'known_hosts.old' ||
        name === 'authorized_keys'
      ) {
        continue;
      }
      const full = path.join(sshDir, name);
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.size > 64 * 1024) continue;
        const head = fs.readFileSync(full, 'utf8').slice(0, 64);
        if (head.includes('PRIVATE KEY')) {
          keys.push(`~/.ssh/${name}`);
        }
      } catch {
        // Skip unreadable files
      }
    }
    return keys.sort();
  } catch {
    return [];
  }
}

export function parseSshConfig(): ConnectionProfile[] {
  const configPath = getSshConfigPath();
  if (!fs.existsSync(configPath)) return [];

  const blocks = parseConfigFile(configPath, new Set());
  const concreteAliases: string[] = [];
  const seen = new Set<string>();

  for (const block of blocks) {
    for (const pat of block.patterns) {
      if (pat.includes('*') || pat.includes('?') || pat.startsWith('!')) continue;
      if (!seen.has(pat)) {
        seen.add(pat);
        concreteAliases.push(pat);
      }
    }
  }

  let defaultUser = process.env.USER || process.env.LOGNAME || 'user';
  try {
    defaultUser = os.userInfo().username || defaultUser;
  } catch {
    // Minimal container without /etc/passwd entry
  }
  const profiles: ConnectionProfile[] = [];

  for (const alias of concreteAliases) {
    // OpenSSH uses first-match-wins per option across all matching Host blocks
    const resolved: Record<string, string> = {};
    const identityFiles: string[] = [];

    for (const block of blocks) {
      if (block.patterns.length === 0) continue;
      if (!matchesHostPatterns(alias, block.patterns)) continue;
      for (const [k, vals] of Object.entries(block.options)) {
        if (k === 'identityfile') {
          for (const v of vals) {
            if (!identityFiles.includes(v)) identityFiles.push(v);
          }
        } else if (!(k in resolved) && vals.length > 0) {
          resolved[k] = vals[0];
        }
      }
    }

    const hostName = (resolved['hostname'] || alias).replace(/%h/g, alias);
    const portNum = resolved['port'] ? parseInt(resolved['port'], 10) : 22;
    const username = resolved['user'] || defaultUser;
    const identityFile = identityFiles[0];
    const proxyJump = resolved['proxyjump'] && resolved['proxyjump'].toLowerCase() !== 'none'
      ? resolved['proxyjump']
      : undefined;
    const forwardAgent = resolved['forwardagent']?.toLowerCase() === 'yes';

    profiles.push({
      id: `sshcfg:${alias}`,
      name: alias,
      host: hostName,
      port: Number.isInteger(portNum) && portNum > 0 && portNum <= 65535 ? portNum : 22,
      username,
      authMethod: identityFile ? 'key' : process.env.SSH_AUTH_SOCK ? 'agent' : 'auto',
      identityFile,
      proxyJump,
      forwardAgent,
      source: 'ssh-config',
    });
  }

  return profiles;
}

export function resolveSshConfigHost(aliasOrHost: string): {
  host: string;
  port: number;
  username: string;
  identityFile?: string;
  proxyJump?: string;
} | null {
  const all = parseSshConfig();
  const exact = all.find((p) => p.name === aliasOrHost);
  if (exact) {
    return {
      host: exact.host,
      port: exact.port,
      username: exact.username,
      identityFile: exact.identityFile,
      proxyJump: exact.proxyJump,
    };
  }
  return null;
}
