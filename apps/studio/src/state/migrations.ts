import { AppError } from '../errors.js';
import { ProjectSchema, SCHEMA_VERSION, type Project } from './schema.js';

export type MigrationFn = (data: Record<string, unknown>) => Record<string, unknown>;

const MIGRATIONS: Record<number, MigrationFn> = {
  // Future migrations: 1 -> 2, etc.
};

export function migrateProject(raw: unknown): Project {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError('INVALID_PROJECT', 'Invalid project file format.');
  }

  const record = { ...(raw as Record<string, unknown>) };
  const version = record['schemaVersion'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new AppError('INVALID_PROJECT', 'Project file is missing a valid schemaVersion.');
  }
  if (version > SCHEMA_VERSION) {
    throw new AppError(
      'INVALID_PROJECT',
      `Project schema version ${version} is newer than this version of Synpler supports (v${SCHEMA_VERSION}).`,
    );
  }

  let current = record;
  for (let v = version; v < SCHEMA_VERSION; v++) {
    const migrate = MIGRATIONS[v];
    if (!migrate) {
      throw new AppError('INVALID_PROJECT', `No migration path from schema v${v}.`);
    }
    current = migrate(current);
  }

  const parsed = ProjectSchema.safeParse(current);
  if (!parsed.success) {
    throw new AppError(
      'INVALID_PROJECT',
      'Project file failed validation.',
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
    );
  }
  return parsed.data;
}
