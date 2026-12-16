import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../src/db/client.js';
import { createJobsRepo, type JobsRepo } from '../src/db/jobs.js';
import { runMigrations } from '../src/db/migrate.js';

const insertJob = (db: Db, id: string, status = 'queued'): void => {
  db.prepare(
    `INSERT INTO jobs (id, type, video_id, status, lane, progress, stage, error, payload_json,
                       created_at, started_at, finished_at)
     VALUES (?, 'prepare_video', NULL, ?, NULL, 0, NULL, NULL, NULL, ?, NULL, NULL)`,
  ).run(id, status, Date.now());
};

describe('JobsRepo: pausa', () => {
  let db: Db;
  let repo: JobsRepo;

  beforeEach(() => {
    db = openDatabase(':memory:');
    runMigrations(db);
    repo = createJobsRepo(db);
  });

  it('pausa y reanuda un job en marcha', () => {
    insertJob(db, 'job-1', 'running');
    expect(repo.pause('job-1')).toBe(true);
    expect(repo.byId('job-1')?.status).toBe('paused');
    expect(repo.byId('job-1')?.pausedAt).toBeTypeOf('number');

    expect(repo.resume('job-1', 'running')).toBe(true);
    expect(repo.byId('job-1')?.status).toBe('running');
    expect(repo.byId('job-1')?.pausedAt).toBeNull();
  });

  it('un job en cola se pausa y vuelve a la cola', () => {
    insertJob(db, 'job-2', 'queued');
    expect(repo.pause('job-2')).toBe(true);
    expect(repo.resume('job-2', 'queued')).toBe(true);
    expect(repo.byId('job-2')?.status).toBe('queued');
  });

  it('no se pausa ni se reanuda fuera de estado', () => {
    insertJob(db, 'job-3', 'done');
    expect(repo.pause('job-3')).toBe(false);
    expect(repo.resume('job-3', 'running')).toBe(false);
  });

  it('un job pausado que sobrevive a un reinicio queda interrumpido', () => {
    insertJob(db, 'job-4', 'paused');
    insertJob(db, 'job-5', 'running');
    expect(repo.markOrphansInterrupted()).toBe(2);
    expect(repo.byId('job-4')?.status).toBe('interrupted');
    expect(repo.byId('job-5')?.status).toBe('interrupted');
  });
});