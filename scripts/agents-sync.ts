#!/usr/bin/env node
/**
 * agents-sync — una fuente de verdad (.agents/) y adaptadores generados.
 *
 *   node --experimental-strip-types scripts/agents-sync.ts          # escribe
 *   node --experimental-strip-types scripts/agents-sync.ts --check  # solo verifica
 *
 * Diseño: un módulo por agente en scripts/agents-sync/adapters/. Para añadir
 * otro agente, crea el adaptador y regístralo en ADAPTERS. Antes de hacerlo,
 * consulta su documentación actual y anótala en docs/agents.md.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { parseFrontmatter } from './agents-sync/frontmatter.ts';
import type { Adapter, Role, Skill } from './agents-sync/types.ts';
import { claudeAdapter } from './agents-sync/adapters/claude.ts';
import { opencodeAdapter } from './agents-sync/adapters/opencode.ts';
import { genericAdapter } from './agents-sync/adapters/generic.ts';

const ADAPTERS: Adapter[] = [claudeAdapter, opencodeAdapter, genericAdapter];
const ROLE_DIR = '.agents/agents';
const SKILL_DIR = '.agents/skills';
const CHECK = process.argv.includes('--check');
const ROOT = process.cwd();

const problems: string[] = [];
const written: string[] = [];

function loadRoles(): Role[] {
  const dir = join(ROOT, ROLE_DIR);
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => {
      const sourcePath = `${ROLE_DIR}/${file}`;
      const parsed = parseFrontmatter(readFileSync(join(ROOT, sourcePath), 'utf8'));
      const id = file.replace(/\.md$/, '');
      const permissions = (parsed.data.permissions ?? {}) as Record<string, unknown>;

      if (!parsed.data.description) throw new Error(`${sourcePath}: falta description`);

      return {
        id,
        name: typeof parsed.data.name === 'string' ? parsed.data.name : id,
        description: String(parsed.data.description),
        skills: Array.isArray(parsed.data.skills) ? (parsed.data.skills as string[]) : [],
        permissions: {
          edit: permissions.edit === true,
          shell: permissions.shell === true,
          network: permissions.network === true,
        },
        model: typeof parsed.data.model === 'string' ? parsed.data.model : undefined,
        body: parsed.body,
        sourcePath,
      } satisfies Role;
    });
}

function loadSkills(): Skill[] {
  const dir = join(ROOT, SKILL_DIR);
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'SKILL.md')))
    .map((entry) => ({ id: entry.name, path: `${SKILL_DIR}/${entry.name}/SKILL.md` }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function writeGenerated(relativePath: string, content: string): void {
  const absolute = join(ROOT, relativePath);
  const current = existsSync(absolute) ? readFileSync(absolute, 'utf8') : null;
  if (current === content) return;

  if (CHECK) {
    problems.push(`desactualizado: ${relativePath}`);
    return;
  }

  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, 'utf8');
  written.push(relativePath);
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function ensureSymlink(relativePath: string, target: string): void {
  const absolute = join(ROOT, relativePath);

  if (isSymlink(absolute)) {
    const current = readlinkSync(absolute);
    if (current === target) return;
    if (CHECK) {
      problems.push(`symlink con destino distinto: ${relativePath} (${current} ≠ ${target})`);
      return;
    }
    unlinkSync(absolute);
  } else if (existsSync(absolute)) {
    problems.push(`${relativePath} existe y no es un symlink; muévelo o bórralo`);
    return;
  }

  if (CHECK) {
    problems.push(`falta symlink: ${relativePath} → ${target}`);
    return;
  }

  mkdirSync(dirname(absolute), { recursive: true });
  symlinkSync(target, absolute);
  written.push(relativePath);
}

/** Limpia ficheros generados que ya no corresponden a ningún rol/skill. */
function cleanManagedDir(directory: string, expected: Set<string>): void {
  const absolute = join(ROOT, directory);
  if (!existsSync(absolute)) return;

  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const relativePath = `${directory}/${entry.name}`;
    if (expected.has(relativePath) || expected.has(relativePath.replace(/\/$/, ''))) continue;

    const full = join(ROOT, relativePath);
    if (entry.isSymbolicLink()) {
      if (CHECK) {
        problems.push(`symlink obsoleto: ${relativePath}`);
      } else {
        unlinkSync(full);
        written.push(`${relativePath} (eliminado)`);
      }
      continue;
    }

    if (entry.isFile()) {
      const content = readFileSync(full, 'utf8');
      if (!content.startsWith('---') && !content.includes('GENERADO — no editar')) continue;
      if (CHECK) {
        problems.push(`fichero generado obsoleto: ${relativePath}`);
      } else {
        rmSync(full);
        written.push(`${relativePath} (eliminado)`);
      }
    }
  }
}

function main(): void {
  const roles = loadRoles();
  const skills = loadSkills();
  if (roles.length === 0) throw new Error(`No hay roles en ${ROLE_DIR}`);
  if (skills.length === 0) throw new Error(`No hay skills en ${SKILL_DIR}`);

  const context = {
    root: ROOT,
    roles,
    skills,
    readFile: (relativePath: string) => readFileSync(join(ROOT, relativePath), 'utf8'),
    exists: (relativePath: string) => existsSync(join(ROOT, relativePath)),
  };

  console.log(`Fuente: ${roles.length} roles · ${skills.length} skills`);
  console.log(`Modo: ${CHECK ? 'comprobación' : 'escritura'}`);

  for (const adapter of ADAPTERS) {
    const result = adapter.generate(context);
    const expected = new Set<string>();

    for (const file of result.files) {
      expected.add(file.path);
      writeGenerated(file.path, file.content);
    }
    for (const link of result.symlinks) {
      expected.add(link.path);
      ensureSymlink(link.path, link.target);
    }
    for (const directory of result.managedDirs ?? []) {
      cleanManagedDir(directory, expected);
    }

    console.log(`  ${adapter.id}: ${result.files.length} ficheros, ${result.symlinks.length} symlinks`);
  }

  if (problems.length > 0) {
    console.error(`\n${problems.length} problema(s):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    if (CHECK) {
      console.error('\nEjecuta `make agents-sync` y revisa el diff.');
      process.exit(1);
    }
  }

  if (!CHECK) {
    console.log(written.length ? `\nActualizados: ${written.length}` : '\nSin cambios.');
  } else {
    console.log('\nLos adaptadores coinciden con .agents/.');
  }
}

main();