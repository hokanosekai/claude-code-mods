import { describe, expect, test } from 'claude-code/testing';
import { runAppFileTool, validAppPath } from './app-files';
import { YES, YES_SESSION } from './approval';

const PKG = 'com.example.app';
const ok = (stdout: string) => ({ ok: true, stdout, stderr: '', exitCode: 0 });

function world(sizes: Record<string, number>, answer = YES) {
  const calls: string[][] = [];
  const asked: string[] = [];
  let approval = '';
  const deps = {
    run: async (argv: string[]) => {
      calls.push(argv);
      if (argv[3] === 'stat') { const path = (argv[6] ?? '').replace(/^'|'$/g, ''); return path in sizes ? ok(`${sizes[path]}\n`) : { ok: false, stdout: '', stderr: 'No such file', exitCode: 1 }; }
      if (argv[3] === 'ls') return ok('total 8\n-rw------- 1 u0_a1 u0_a1 4096 2026-10-07 10:00 app.db\n-rw------- 1 u0_a1 u0_a1 32768 2026-10-07 10:00 app.db-wal\n');
      if (argv[1] === 'pidof') return ok('4242\n');
      if (argv[3] === 'cat') return ok('Name:\tcom.example.app\nState:\tS (sleeping)\nVmSize:\t  3000000 kB\nVmRSS:\t  812344 kB\nThreads:\t42\n');
      if (argv[1] === 'dumpsys') return ok('** MEMINFO in pid 4242 **\n   TOTAL PSS:   912345   TOTAL RSS:  999999\n');
      if (argv[1] === 'df') return ok('Filesystem 1K-blocks Used Available Use% Mounted on\n/dev/block/dm-9 117000000 90000000 26000000 78% /data\n');
      return ok('');
    },
    processRun: async (argv: string[]) => { calls.push(argv); const files = argv.slice(7); return { exitCode: 0, stdout: files.map((remote) => `/tmp/android-adb-pull-abc123/${remote.split('/').at(-1)}\t${sizes[remote]}`).join('\n') + '\n', stderr: '' }; },
    ask: async (question: string) => { asked.push(question); return answer; },
    approval: { get: async () => approval, set: async (value: string) => { approval = value; } },
    adbPath: '/opt/adb',
  };
  return { deps, calls, asked };
}

describe('private app files', () => {
  test('path validation keeps run-as inside the app sandbox', () => {
    expect(validAppPath('databases/app.db')).toBe(true);
    expect(validAppPath('files/models/qwen3.gguf')).toBe(true);
    expect(validAppPath('files/../../secret')).toBe(false);
    expect(validAppPath('/data/data/x')).toBe(false);
    expect(validAppPath('lib/libfoo.so')).toBe(false);
  });

  test('pulls a SQLite base with its -wal and -shm, sizes checked first, one confirmation', async () => {
    const w = world({ 'databases/app.db': 4096, 'databases/app.db-wal': 32768 });
    const result = await runAppFileTool('adb_pull_app_file', { path: 'databases/app.db' }, 'device-1', PKG, w.deps);
    expect(result.ok).toBe(true);
    expect((result.files as Array<{ remote: string }>).map((file) => file.remote)).toEqual(['databases/app.db', 'databases/app.db-wal']);
    expect(result.directory).toBe('/tmp/android-adb-pull-abc123');
    expect(w.asked.length).toBe(1);
    expect(w.asked[0]).toContain('app.db-wal (32768 bytes)');
    const script = w.calls.find((argv) => argv[0] === 'sh')!;
    expect(script[4]).toBe('/opt/adb');
    expect(script.slice(7)).toEqual(['databases/app.db', 'databases/app.db-wal']);
  });

  test('refuses a file above the byte bound before asking and before any transfer', async () => {
    const w = world({ 'files/models/big.gguf': 3 * 1024 * 1024 * 1024 });
    const result = await runAppFileTool('adb_pull_app_file', { path: 'files/models/big.gguf' }, 'device-1', PKG, w.deps);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('above the');
    expect(w.asked.length).toBe(0);
    expect(w.calls.some((argv) => argv[0] === 'sh')).toBe(false);
  });

  test('a declined confirmation transfers nothing; the session answer is remembered', async () => {
    const declined = world({ 'files/a.txt': 10 }, 'Cancel');
    expect((await runAppFileTool('adb_pull_app_file', { path: 'files/a.txt' }, 'device-1', PKG, declined.deps)).ok).toBe(false);
    expect(declined.calls.some((argv) => argv[0] === 'sh')).toBe(false);
    const session = world({ 'files/a.txt': 10 }, YES_SESSION);
    await runAppFileTool('adb_pull_app_file', { path: 'files/a.txt' }, 'device-1', PKG, session.deps);
    await runAppFileTool('adb_pull_app_file', { path: 'files/a.txt' }, 'device-1', PKG, session.deps);
    expect(session.asked.length).toBe(1);
  });

  test('lists a private directory and reads the process picture', async () => {
    const w = world({});
    const listing = await runAppFileTool('adb_list_app_files', { dir: 'databases' }, 'device-1', PKG, w.deps);
    expect(listing.ok).toBe(true);
    expect(listing.listing).toContain('app.db-wal');
    const process = await runAppFileTool('adb_app_process', {}, 'device-1', PKG, w.deps);
    expect(process).toMatchObject({ ok: true, pid: '4242', rssKb: 812344, threads: 42, totalPssKb: 912345, dataFreeKb: 26000000 });
  });
});
