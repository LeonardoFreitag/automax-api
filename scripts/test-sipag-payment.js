#!/usr/bin/env node
/**
 * Testes do módulo sipagPayment (máquina de estados, guardas 409/422, estorno,
 * expiração). Não precisam de banco: o router real roda sobre um repositório
 * em memória.
 *
 *   pnpm test:sipag
 *
 * O projeto não tem test runner instalado, então isto usa o que já existe:
 * compila `src` com o Babel do build para uma pasta temporária e roda o
 * `node --test` nativo em cima do resultado.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');

// Spec compilado a rodar (relativo a `src`, com extensão .js). O default é o
// do sipagPayment; `pnpm test:sessions` passa o das sessões.
const SPEC =
  process.argv[2] || 'modules/sipagPayment/__tests__/sipagPayment.spec.js';
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'automax-sipag-test-'));

function run(command, args, { env, quiet } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: quiet ? 'pipe' : 'inherit',
    env: { ...process.env, ...env },
  });

  // O Babel desta versão despeja avisos de depreciação a cada arquivo; só
  // interessa a saída dele quando a compilação falha.
  if (quiet && result.status !== 0) {
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
  }

  return result.status;
}

let status = run(
  process.execPath,
  [
    path.join(root, 'node_modules/@babel/cli/bin/babel.js'),
    'src',
    '--extensions',
    '.js,.ts',
    '--out-dir',
    outDir,
    '--copy-files',
  ],
  { quiet: true },
);

if (status === 0) {
  status = run(
    process.execPath,
    [
      '--test',
      '--test-reporter=spec',
      path.join(outDir, SPEC),
    ],
    // O código compilado fica fora do projeto; as dependências continuam aqui.
    { env: { NODE_PATH: path.join(root, 'node_modules') } },
  );
}

fs.rmSync(outDir, { recursive: true, force: true });
process.exit(status === null ? 1 : status);
