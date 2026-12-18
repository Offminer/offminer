// Small helpers for the bots' private env files (~/.config/offminer/*.env): KEY=VALUE lines, read and updated in
// place with mode 0600. Values are returned to the caller and never printed here.
import { readFileSync, writeFileSync, renameSync, statSync, chmodSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export const CONFIG_DIR = join(homedir(), '.config', 'offminer');

export function expandHome(p) {
  return String(p).startsWith('~/') ? join(homedir(), String(p).slice(2)) : String(p);
}

/// Parses KEY=VALUE lines. Blank lines and # comments are skipped; "export " and matching quotes are removed.
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v[0] === '"' && v.at(-1) === '"') || (v[0] === "'" && v.at(-1) === "'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/// Reads an env file. Returns { values, loose } where loose is true when group or others can read it.
export function readEnvFile(file) {
  const path = expandHome(file);
  if (!existsSync(path)) throw new Error(`no file at ${path}`);
  const loose = (statSync(path).mode & 0o077) !== 0;
  return { values: parseEnv(readFileSync(path, 'utf8')), loose, path };
}

/// Sets keys in an env file, keeping the other lines as they are, and leaves it at mode 0600. The write is atomic.
export function updateEnvFile(file, updates) {
  const path = expandHome(file);
  for (const [k, v] of Object.entries(updates)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`bad key ${k}`);
    if (/[\r\n]/.test(String(v))) throw new Error(`the value for ${k} has a line break`);
  }
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/) : [];
  if (lines.length && lines.at(-1) === '') lines.pop();
  const left = new Map(Object.entries(updates));
  const next = lines.map((line) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m && left.has(m[1])) {
      const v = left.get(m[1]);
      left.delete(m[1]);
      return `${m[1]}=${v}`;
    }
    return line;
  });
  for (const [k, v] of left) next.push(`${k}=${v}`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${next.join('\n')}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  return path;
}

/// Replaces every occurrence of the given secrets in a string, so error text can be shown without them.
export function scrub(text, secrets) {
  let s = String(text);
  for (const v of secrets) if (v && String(v).length >= 4) s = s.split(String(v)).join('<hidden>');
  return s;
}
