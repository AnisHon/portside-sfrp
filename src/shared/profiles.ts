import type { ConnectionProfile } from './types.ts';

export function exportProfiles(profiles: ConnectionProfile[]) {
  return { version: 1, connections: profiles.map(({ name, host, port, username, authMethod, initialPath, group, favorite }) =>
    ({ name, host, port, username, authMethod, initialPath, group, favorite })) };
}

export function parseProfiles(raw: unknown) {
  const data = raw as ReturnType<typeof exportProfiles>;
  if (data?.version !== 1 || !Array.isArray(data.connections) || data.connections.length > 500) {
    throw new Error('Invalid profile file');
  }
  return data.connections.map(item => {
    if (!item || ![item.name, item.host, item.username].every(v => typeof v === 'string' &&
        v.trim().length && v.length <= 255 && !/[\0\r\n]/.test(v)) ||
        !Number.isInteger(item.port) || item.port < 1 || item.port > 65535 ||
        !['agent', 'key', 'auto', 'password'].includes(item.authMethod)) throw new Error('Invalid profile');
    return {
      name: item.name.trim(), host: item.host.trim(), port: item.port, username: item.username.trim(),
      authMethod: item.authMethod, group: typeof item.group === 'string' ? item.group.trim().slice(0, 64) : '',
      favorite: item.favorite === true,
      initialPath: typeof item.initialPath === 'string' && item.initialPath.startsWith('/') ? item.initialPath : undefined,
    };
  });
}
