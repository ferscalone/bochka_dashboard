import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const bundled = resolve(root, '.toolchain/ziglang/zig' + (process.platform === 'win32' ? '.exe' : ''));
const zig = process.env.ZIG || (existsSync(bundled) ? bundled : 'zig');
const result = spawnSync(zig, [
  'c++', '-target', 'wasm32-freestanding', '-std=c++11', '-nostdlib',
  '-fno-exceptions', '-fno-rtti', '-Oz', '-Wl,--no-entry', '-Wl,--strip-all',
  ...['init', 'tick', 'command', 'get'].map(fn => '-Wl,--export=' + fn),
  'firmware/wasm.cpp', '-o', 'server/controller.wasm'
], { cwd: root, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status;
