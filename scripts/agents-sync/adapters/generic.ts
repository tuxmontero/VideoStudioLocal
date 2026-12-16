import type { Adapter } from '../types.ts';

const BEGIN = '<!-- BEGIN GENERATED:roles -->';
const END = '<!-- END GENERATED:roles -->';

function permissionsLabel(edit: boolean, shell: boolean, network: boolean): string {
  return `edit: ${edit} · shell: ${shell} · network: ${network}`;
}

/**
 * Agentes sin subagentes nativos (Codex, Cursor, Gemini CLI…): bloque "Roles"
 * dentro de AGENTS.md, para usarlo como "actúa como <rol>".
 */
export const genericAdapter: Adapter = {
  id: 'generic',
  docsUrl: 'https://agents.md/',
  summary: 'Codex/Cursor/otros: bloque de roles embebido en AGENTS.md entre marcadores.',
  generate({ roles, readFile }) {
    const current = readFile('AGENTS.md');
    const start = current.indexOf(BEGIN);
    const stop = current.indexOf(END);
    if (start === -1 || stop === -1 || stop < start) {
      throw new Error(`AGENTS.md debe contener ${BEGIN} y ${END}`);
    }

    const parts: string[] = [
      BEGIN,
      '',
      'Esta sección se genera desde `.agents/agents/*.md`. Para asumir un rol, di:',
      '"actúa como `<rol>`" y sigue sus instrucciones al pie de la letra.',
      '',
    ];

    for (const role of roles) {
      parts.push(`### ${role.id}`, '', role.description, '');
      parts.push(
        `Permisos: ${permissionsLabel(role.permissions.edit, role.permissions.shell, role.permissions.network)}`,
      );
      parts.push(`Skills: ${role.skills.map((skill) => `\`${skill}\``).join(', ') || '(ninguna)'}`, '');
      parts.push(role.body, '');
    }

    parts.push(END);

    const next = current.slice(0, start) + parts.join('\n') + current.slice(stop + END.length);
    return { files: [{ path: 'AGENTS.md', content: next }], symlinks: [] };
  },
};