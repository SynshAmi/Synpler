import { describe, expect, it } from 'vitest';
import { createDefaultProject } from '../../src/state/schema.js';
import { migrateProject } from '../../src/state/migrations.js';

describe('schema migrations', () => {
  it('validates a v1 project', () => {
    const project = createDefaultProject('Test Project', 124.5);
    const migrated = migrateProject(project);
    expect(migrated).toEqual(project);
  });

  it('rejects non-object inputs and missing schemaVersion', () => {
    expect(() => migrateProject(null)).toThrow();
    expect(() => migrateProject([])).toThrow();
    expect(() => migrateProject({})).toThrow();
    expect(() => migrateProject({ schemaVersion: 0 })).toThrow();
  });

  it('rejects newer schema versions', () => {
    const project = createDefaultProject('Future') as unknown as Record<string, unknown>;
    project['schemaVersion'] = 99;
    expect(() => migrateProject(project)).toThrow(/newer/i);
  });

  it('rejects invalid field types inside v1 project', () => {
    const project = createDefaultProject('Bad BPM') as unknown as Record<string, unknown>;
    project['bpm'] = 999;
    expect(() => migrateProject(project)).toThrow();
  });
});
