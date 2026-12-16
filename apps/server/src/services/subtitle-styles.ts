import { randomUUID } from 'node:crypto';
import type { SubtitleStyle, SubtitleStyleRecord } from '@videostudio/shared';
import type { SubtitleStylesRepo } from '../db/subtitle-styles.js';
import { HttpError } from '../http-error.js';

export class SubtitleStylesService {
  constructor(private readonly repo: SubtitleStylesRepo) {}

  list(): SubtitleStyleRecord[] {
    return this.repo.list();
  }

  create(input: { name: string; style: SubtitleStyle }): SubtitleStyleRecord {
    return this.repo.insert({ id: randomUUID(), name: input.name.trim(), style: input.style });
  }

  remove(id: string): void {
    if (!this.repo.delete(id)) throw new HttpError(404, 'Estilo no encontrado.');
  }
}
