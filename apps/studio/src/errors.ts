export type AppErrorCode =
  | 'DECODE_FAILED'
  | 'FILE_TOO_LONG'
  | 'STORAGE_FAILED'
  | 'STORAGE_FULL'
  | 'INVALID_PROJECT'
  | 'INVALID_ZIP'
  | 'AUDIO_ENGINE_ERROR'
  | 'WORKER_ERROR'
  | 'ML_OFFLINE'
  | 'ML_ERROR'
  | 'CAPTURE_ERROR';

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly userMessage: string;
  readonly detail?: string;

  constructor(code: AppErrorCode, userMessage: string, detail?: string) {
    super(userMessage);
    this.name = 'AppError';
    this.code = code;
    this.userMessage = userMessage;
    this.detail = detail;
  }
}

export function toAppError(err: unknown, code: AppErrorCode, userMessage: string): AppError {
  if (err instanceof AppError) return err;
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return new AppError(code, userMessage, detail);
}
