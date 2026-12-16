import type { Adapter, Role } from '../types.ts';
import { yamlString } from '../frontmatter.ts';

/**
 * Claude Code: .claude/agents/<rol>.md + .claude/skills/ (symlinks relativos).
 * Formato consultado: https://docs.claude.com/en/docs/claude-code/sub-agents
 */
function toolsFor(role: Role): string {
  const tools = ['Read', 'Grep', 'Glob', 'TodoWrite'];
  if (role.permissions.edit) tools.push('Edit', 'Write');
  if (role.permissions.shell) tools.push('Bash');
  if (role.permissions.network) tools.push('WebFetch', 'WebSearch');
  return tools.join(', ');
}

function renderRole(role: Role): string {
  const lines = [
    '---',
    `name: ${role.id}`,
    `description: ${yamlString(role.description)}`,
    `tools: ${toolsFor(role)}`,
  ];
  if (role.model && role.model !== 'inherit') lines.push(`model: ${role.model}`);
  lines.push('---', '');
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

export const claudeAdapter: Adapter = {
  id: 'claude',
  docsUrl: 'https://docs.claude.com/en/docs/claude-code/sub-agents',
  summary: 'Claude Code: agentes en .claude/agents y skills por symlink relativo en .claude/skills.',
  generate({ roles, skills }) {
    return {
      files: roles.map((role) => ({
        path: `.claude/agents/${role.id}.md`,
        content: renderRole(role),
      })),
      symlinks: skills.map((skill) => ({
        path: `.claude/skills/${skill.id}`,
        target: `../../.agents/skills/${skill.id}`,
      })),
      managedDirs: ['.claude/agents', '.claude/skills'],
    };
  },
};