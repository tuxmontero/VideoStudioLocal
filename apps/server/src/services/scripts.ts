import { randomUUID } from 'node:crypto';
import type { Script } from '@videostudio/shared';
import type { ScriptsRepo } from '../db/scripts.js';
import { HttpError } from '../http-error.js';

export class ScriptsService {
  constructor(private readonly repo: ScriptsRepo) {}

  list(): Script[] {
    return this.repo.list();
  }

  create(input: { title: string; body: string }): Script {
    return this.repo.insert({ id: randomUUID(), title: input.title, body: input.body });
  }

  update(id: string, patch: { title?: string; body?: string }): Script {
    if (!this.repo.byId(id)) throw new HttpError(404, 'Guion no encontrado.');
    const updated = this.repo.update(id, patch);
    if (!updated) throw new HttpError(404, 'Guion no encontrado.');
    return updated;
  }

  remove(id: string): void {
    if (!this.repo.delete(id)) throw new HttpError(404, 'Guion no encontrado.');
  }
}
