import { homedir } from 'node:os';
import { join } from 'node:path';

export const PORT = Number(process.env.DURUN_OS_PORT ?? 7340);
export const DATA_DIR = process.env.DURUN_OS_DATA_DIR ?? join(homedir(), '.durun-os');
export const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
