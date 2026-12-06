// 自動テストの前に読み込み、人間の Claude Code の置き場所（~/.claude と資格情報）を読まないようにする。
// 2 つの変数を一時ディレクトリへ向け、実体のパスが本物を指していれば走る前に止める。子のテストのプロセスは環境を受け継ぐ。
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentPlatform, isolationProblem } from '../claude-link/src/platform.ts';

if (!process.env.CLAUDE_CONFIG_DIR || !process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR) {
  const dir = mkdtempSync(join(tmpdir(), 'durun-os-test-claude-'));
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'config');
  process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = join(dir, 'secure');
}

const realpath = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

const problem = isolationProblem(currentPlatform(), realpath);
if (problem) {
  process.stderr.write(`テストを止めました: ${problem}\n`);
  process.exit(1);
}
