/** Sobe a API (porta 3333) e o front com recarga automática (porta 5173) num comando só. */
import { spawn, type ChildProcess } from 'node:child_process';
import { config } from '../config.ts';

const procs: ChildProcess[] = [];
const API_PORT = process.env.API_PORT ?? '3333';
const run = (name: string, cmd: string, args: string[], env: Record<string, string> = {}) => {
  const p = spawn(cmd, args, { cwd: config.root, stdio: 'inherit', env: { ...process.env, FORCE_COLOR: '1', ...env } });
  p.on('exit', (code) => {
    if (code !== 0 && code !== null) console.error(`[${name}] saiu com código ${code}`);
    shutdown();
  });
  procs.push(p);
};

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  for (const p of procs) p.kill('SIGINT');
  setTimeout(() => process.exit(0), 1500);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// a API usa sempre a própria porta (ferramentas que injetam PORT não podem fazê-la colidir com o Vite)
run('api', process.execPath, ['--watch-path=server', 'server/index.ts'], { PORT: API_PORT });
run('web', process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'], { API_PORT });
console.log('\n  Painel: http://localhost:5173/admin   ·   App do aluno: http://localhost:5173/app\n');
