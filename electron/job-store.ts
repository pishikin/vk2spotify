import { app } from 'electron';
import { existsSync } from 'fs';
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import type { TransferJob } from '../src/lib/job-types';
import { createSerializedAppError } from '../src/lib/app-error';

const JOBS_DIR_NAME = 'vk2spotify-jobs-v2';
const ACTIVE_FILE_NAME = 'active-job.json';

interface ActiveJobPointer {
  activeJobId: string | null;
}

function getJobsDir(): string {
  return join(app.getPath('userData'), JOBS_DIR_NAME);
}

function getActiveFilePath(): string {
  return join(getJobsDir(), ACTIVE_FILE_NAME);
}

function getJobFilePath(jobId: string): string {
  return join(getJobsDir(), `${jobId}.json`);
}

async function ensureJobsDir(): Promise<void> {
  await mkdir(getJobsDir(), { recursive: true });
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const tempPath = `${filePath}.tmp`;
  await writeFile(tempPath, JSON.stringify(data, null, 2), 'utf-8');
  await rename(tempPath, filePath);
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  if (!existsSync(filePath)) return null;

  const raw = await readFile(filePath, 'utf-8');
  return JSON.parse(raw) as T;
}

export async function upsertJob(job: TransferJob): Promise<TransferJob> {
  try {
    await ensureJobsDir();

    const nextJob: TransferJob = {
      ...job,
      updatedAt: new Date().toISOString(),
    };

    await atomicWriteJson(getJobFilePath(nextJob.id), nextJob);
    await atomicWriteJson(getActiveFilePath(), { activeJobId: nextJob.id } satisfies ActiveJobPointer);

    return nextJob;
  } catch (error) {
    throw createSerializedAppError({
      code: 'JOB_IO',
      message: `Failed to save job: ${(error as Error).message}`,
      recoverable: false,
      stage: 'job',
      stepHint: 'vk_auth',
    });
  }
}

export async function getActiveJob(): Promise<TransferJob | null> {
  try {
    await ensureJobsDir();
    const pointer = await readJsonFile<ActiveJobPointer>(getActiveFilePath());

    if (!pointer?.activeJobId) {
      return null;
    }

    return await readJsonFile<TransferJob>(getJobFilePath(pointer.activeJobId));
  } catch (error) {
    throw createSerializedAppError({
      code: 'JOB_IO',
      message: `Failed to load active job: ${(error as Error).message}`,
      recoverable: true,
      stage: 'job',
      stepHint: 'vk_auth',
    });
  }
}

export async function clearActiveJob(): Promise<void> {
  try {
    await ensureJobsDir();
    await atomicWriteJson(getActiveFilePath(), { activeJobId: null } satisfies ActiveJobPointer);
  } catch (error) {
    throw createSerializedAppError({
      code: 'JOB_IO',
      message: `Failed to clear active job: ${(error as Error).message}`,
      recoverable: true,
      stage: 'job',
      stepHint: 'vk_auth',
    });
  }
}

export async function deleteJob(jobId: string): Promise<void> {
  try {
    await ensureJobsDir();
    const filePath = getJobFilePath(jobId);

    if (existsSync(filePath)) {
      await rm(filePath, { force: true });
    }

    const pointer = await readJsonFile<ActiveJobPointer>(getActiveFilePath());
    if (pointer?.activeJobId === jobId) {
      await clearActiveJob();
    }
  } catch (error) {
    throw createSerializedAppError({
      code: 'JOB_IO',
      message: `Failed to delete job: ${(error as Error).message}`,
      recoverable: true,
      stage: 'job',
      stepHint: 'vk_auth',
    });
  }
}
