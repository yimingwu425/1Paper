import { defineConfig, type UserConfig } from 'vite';
import react from '@vitejs/plugin-react';

const disableNodeWebStorage = Boolean(
  (
    globalThis as {
      process?: { allowedNodeEnvironmentFlags?: ReadonlySet<string> };
    }
  ).process?.allowedNodeEnvironmentFlags?.has('--no-experimental-webstorage'),
);
const workerExecArgv = disableNodeWebStorage ? ['--no-experimental-webstorage'] : [];

const config: UserConfig & { test?: Record<string, unknown> } = {
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 47832,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:47831' },
  },
  test: {
    poolOptions: {
      forks: { execArgv: workerExecArgv },
      threads: { execArgv: workerExecArgv },
    },
  },
};

export default defineConfig(config);
