export interface Frontmatter {
  data: Record<string, unknown>;
  body: string;
}

function parseValue(raw: string): unknown {
  const value = raw.trim();
  if (value.startsWith('[') && value.endsWith(']')) {
    return value
      .slice(1, -1)
      .split(',')
      .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
      .filter((item) => item.length > 0);
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const record: Record<string, boolean> = {};
    for (const pair of value.slice(1, -1).split(',')) {
      const [key, val] = pair.split(':');
      if (!key || val === undefined) continue;
      record[key.trim()] = val.trim() === 'true';
    }
    return record;
  }
  return value.replace(/^['"]|['"]$/g, '');
}

/** Parser deliberadamente mínimo: solo el YAML que usamos en `.agents/`. */
export function parseFrontmatter(source: string): Frontmatter {
  if (!source.startsWith('---')) return { data: {}, body: source };

  const end = source.indexOf('\n---', 3);
  if (end === -1) throw new Error('Frontmatter sin cierre ---');

  const data: Record<string, unknown> = {};
  for (const line of source.slice(3, end).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf(':');
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    data[key] = parseValue(trimmed.slice(separator + 1));
  }

  const body = source
    .slice(end + 4)
    .replace(/^\r?\n+/, '')
    .trimEnd();

  return { data, body };
}

export function yamlString(value: string): string {
  return JSON.stringify(value);
}