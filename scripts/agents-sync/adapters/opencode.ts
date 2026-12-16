import type { Adapter, Role } from '../types.ts';
import { yamlString } from '../frontmatter.ts';

/**
 * OpenCode V2: .opencode/agents/<rol>.md con `mode: subagent` y `permissions`.
 * Skills: OpenCode descubre `.agents/skills` de forma nativa (fuente de
 * compatibilidad documentada), así que NO se duplican en `.opencode/skills`.
 * Formato consultado: https://opencode.ai/docs/agents/
 */
function renderRole(role: Role): string {
  const allow = (action: string, granted: boolean, resource = '*') => [
    `  - action: ${action}`,
    `    resource: ${yamlString(resource)}`,
    `    effect: ${granted ? 'allow' : 'deny'}`,
  ];

  const permissions = [
    ...allow('read', true),
    ...allow('grep', true),
    ...allow('glob', true),
    ...allow('edit', role.permissions.edit),
    ...allow('shell', role.permissions.shell),
    ...allow('webfetch', role.permissions.network),
    ...allow('websearch', role.permissions.network),
  ];

  const lines = [
    '---',
    `description: ${yamlString(role.description)}`,
    'mode: subagent',
  ];
  if (role.model && role.model !== 'inherit') lines.push(`model: ${role.model}`);
  lines.push('permissions:', ...permissions, '---', '');
  lines.push(
    `<!-- GENERADO — no editar, modificar ${role.sourcePath} y ejecutar: make agents-sync -->`,
    '',
    role.body,
    '',
    '## Skills recomendadas',
    '',
  );
  for (const skill of role.skills) lines.push(`- \`${skill}\` (.agents/skills/${skill}/SKILL.md)`);
  lines.push('');
  return lines.join('\n');
}

export const opencodeAdapter: Adapter = {
  id: 'opencode',
  docsUrl: 'https://opencode.ai/docs/agents/',
  summary: 'OpenCode V2: subagentes en .opencode/agents. Las skills se leen de .agents/skills (nativo).',
  generate({ roles }) {
    return {
      files: roles.map((role) => ({
        path: `.opencode/agents/${role.id}.md`,
        content: renderRole(role),
      })),
      symlinks: [],
      managedDirs: ['.opencode/agents'],
    };
  },
};