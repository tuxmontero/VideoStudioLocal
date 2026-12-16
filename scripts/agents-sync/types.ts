export interface RolePermissions {
  edit: boolean;
  shell: boolean;
  network: boolean;
}

export interface Role {
  id: string;
  name: string;
  description: string;
  skills: string[];
  permissions: RolePermissions;
  model?: string;
  body: string;
  sourcePath: string;
}

export interface Skill {
  id: string;
  path: string;
}

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface GeneratedSymlink {
  path: string;
  /** Destino relativo, siempre dentro del repositorio. */
  target: string;
}

export interface AdapterResult {
  files: GeneratedFile[];
  symlinks: GeneratedSymlink[];
  /** Directorios cuyos ficheros generados obsoletos deben limpiarse. */
  managedDirs?: string[];
}

export interface AdapterContext {
  root: string;
  roles: Role[];
  skills: Skill[];
  readFile(relativePath: string): string;
  exists(relativePath: string): boolean;
}

export interface Adapter {
  id: string;
  docsUrl: string;
  summary: string;
  generate(context: AdapterContext): AdapterResult;
}