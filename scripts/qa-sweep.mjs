#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const suite = process.argv[2];

if (!suite || ['-h', '--help'].includes(suite)) {
  console.log(`Usage: pnpm qa <suite>

Suites:
  rgb-l1    Build the extension, run the RGB-L1 Playwright QA smoke sweep,
            and write test-results/qa/rgb-l1-report.md.

Environment:
  RGB_L1_LIVE=1      Also run live RLN/RGB node checks when configured.
  RLN_NODE_URL=...   RLN node URL for live checks.
  RLN_PASSWORD=...   Optional RLN wallet unlock password for live checks.
`);
  process.exit(suite ? 0 : 1);
}

if (suite !== 'rgb-l1') {
  console.error(`Unknown QA suite: ${suite}`);
  process.exit(1);
}

const startedAt = new Date();
const live = process.env.RGB_L1_LIVE === '1';
const funded = process.env.RGB_L1_FUNDED === '1';
const reportDir = join('test-results', 'qa');
mkdirSync(reportDir, { recursive: true });

const chromiumExecutable = join(process.env.HOME ?? '', '.cache/ms-playwright/chromium-1217/chrome-linux64/chrome');
const chromiumInstallStep = existsSync(chromiumExecutable)
  ? {
      name: 'playwright:install-chromium',
      command: 'node',
      args: ['-e', `console.log(${JSON.stringify('Using existing Playwright Chromium at ' + chromiumExecutable)})`],
      required: true,
    }
  : {
      name: 'playwright:install-chromium',
      command: 'pnpm',
      args: ['exec', 'playwright', 'install', 'chromium'],
      required: true,
      timeoutMs: 600000,
    };

const commands = [
  {
    name: 'build:dev',
    command: 'pnpm',
    args: ['run', 'build:dev'],
    required: true,
    env: funded ? { VITE_ENABLE_RGB_L1_QA_HOOKS: 'true' } : undefined,
  },
  chromiumInstallStep,
  {
    name: 'playwright:rgb-l1-smoke',
    command: 'pnpm',
    args: ['exec', 'playwright', 'test', 'tests/qa-rgb-l1.spec.ts', '--reporter=list'],
    required: true,
  },
];

if (funded) {
  commands.push({
    name: 'rgb-l1-funded-harness',
    command: 'node',
    args: ['scripts/rgb-l1-funded-harness.mjs', 'execute'],
    required: false,
  });
}

if (live) {
  commands.push({
    name: 'playwright:rln-assets-balance-live',
    command: 'pnpm',
    args: ['exec', 'playwright', 'test', 'tests/rln-assets-balance.spec.ts', '--reporter=list'],
    // Explicit live opt-in means a live test failure should fail the job.
    // Missing prerequisites should be represented by the spec as skip/blocked,
    // not as a silent optional failure here.
    required: true,
  });
}

function runStep(step) {
  const started = new Date();
  const result = spawnSync(step.command, step.args, {
    stdio: 'pipe',
    encoding: 'utf8',
    env: { ...process.env, ...(step.env || {}) },
    timeout: step.timeoutMs,
  });

  const timedOut = result.error?.code === 'ETIMEDOUT';
  const output = `${result.stdout || ''}${result.stderr || ''}${timedOut ? '\n[qa-sweep] Step timed out.' : ''}`.trim();
  return {
    ...step,
    startedAt: started.toISOString(),
    finishedAt: new Date().toISOString(),
    exitCode: timedOut ? 124 : (result.status ?? 1),
    signal: result.signal,
    output: output.slice(-12000),
  };
}

const results = [];
let failed = false;

for (const step of commands) {
  console.log(`\n[qa:${suite}] running ${step.name}: ${step.command} ${step.args.join(' ')}`);
  const result = runStep(step);
  results.push(result);
  if (result.output) {
    console.log(result.output);
  }
  if (result.exitCode !== 0 && step.required) {
    failed = true;
    break;
  }
  if (result.exitCode !== 0 && step.name === 'rgb-l1-funded-harness' && result.exitCode !== 78) {
    // RGB_L1_FUNDED=1 is an explicit opt-in. Exit 78 is a blocked/prereq state;
    // every other non-zero exit is a real harness failure and must fail the job.
    failed = true;
    break;
  }
}

const gitCommit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
  encoding: 'utf8',
}).stdout.trim();
const gitBranch = spawnSync('git', ['branch', '--show-current'], {
  encoding: 'utf8',
}).stdout.trim();

const passed = results.filter((result) => result.exitCode === 0).length;
const failedSteps = results.filter((result) => result.exitCode !== 0);
const fundedStep = results.find((result) => result.name === 'rgb-l1-funded-harness');
const blocked = [];
if (!live && !funded) blocked.push('Live RGB-L1 funded receive/send checks were not run because neither RGB_L1_LIVE=1 nor RGB_L1_FUNDED=1 was set.');
if (fundedStep?.exitCode === 78) blocked.push('Funded RGB-L1 harness was prepared but blocked waiting for Mutinynet faucet credentials or pre-funded issuer wallet.');

const checklist = [
  ['Prerequisites', failed ? 'fail' : 'pass', 'Build and Playwright smoke prerequisites.'],
  ['Onboarding and RGB-L1 entry points', failed ? 'not-run' : 'pass', 'Default smoke validates popup boots and wallet entry points are visible.'],
  ['Balances and assets', funded && fundedStep?.exitCode === 0 ? 'pass' : live ? (failedSteps.length ? 'fail' : 'pass') : 'blocked', funded ? 'Funded node-less RGB-L1 asset harness requested.' : live ? 'Live balance checks requested.' : 'Requires RGB_L1_FUNDED=1 plus funding credentials or RGB_L1_LIVE=1.'],
  ['Receive / deposit', funded && fundedStep?.exitCode === 0 ? 'pass' : 'blocked', funded ? 'Node-less RGB-L1 harness attempted issuer -> receiver asset transfer.' : 'Requires funded RGB-L1 opt-in.'],
  ['Send / withdraw', funded && fundedStep?.exitCode === 0 ? 'pass' : 'blocked', funded ? 'Node-less RGB-L1 harness attempted receiver -> issuer send-back.' : 'Requires funded RGB-L1 opt-in.'],
  ['Activity and history', funded && fundedStep?.exitCode === 0 ? 'pass' : 'blocked', 'Requires funded receive/send events.'],
  ['Persistence and reload', failed ? 'not-run' : 'pass', 'Smoke test covers reopen-safe clean profile boot; deeper state checks remain live/manual.'],
  ['Error states and diagnostics', failed ? 'not-run' : 'pass', 'Smoke test captures console errors during extension boot.'],
  ['Evidence and reporting', 'pass', 'This report was generated by scripts/qa-sweep.mjs.'],
];

const report = `# RGB L1 QA Sweep Report

- Suite: rgb-l1
- Started: ${startedAt.toISOString()}
- Finished: ${new Date().toISOString()}
- Mode: ${funded ? 'funded node-less RGB-L1 opt-in' : live ? 'live/funded opt-in' : 'default smoke'}
- Git branch: ${gitBranch || '(unknown)'}
- Git commit: ${gitCommit || '(unknown)'}
- Overall result: ${failed ? 'FAIL' : blocked.length ? 'PASS_WITH_BLOCKERS' : 'PASS'}

## Command results

${results.map((result) => `### ${result.name}

- Command: \`${result.command} ${result.args.join(' ')}\`
- Exit code: ${result.exitCode}${result.signal ? ` (${result.signal})` : ''}
- Started: ${result.startedAt}
- Finished: ${result.finishedAt}

\`\`\`text
${result.output || '(no output)'}
\`\`\`
`).join('\n')}

## Checklist summary

| Section | Status | Notes |
| --- | --- | --- |
${checklist.map(([section, status, notes]) => `| ${section} | ${status} | ${notes} |`).join('\n')}

## Blockers

${blocked.length ? blocked.map((item) => `- ${item}`).join('\n') : '- None recorded.'}

## Next live/funded sweep

Run:

\`\`\`bash
MUTINYNET_FAUCET_TOKEN=... pnpm run qa:rgb-l1:funded
# or pre-fund the issuer address from pnpm run qa:rgb-l1:funded:prepare, then:
RGB_L1_SKIP_FAUCET=1 pnpm run qa:rgb-l1:funded
\`\`\`

Use a dedicated test-network wallet. Keep local test state private and never print credentials. See docs/testing/rgb-request-management.md for the separate round-trip and restore checks.
`;

mkdirSync(reportDir, { recursive: true });
const reportPath = join(reportDir, 'rgb-l1-report.md');
writeFileSync(reportPath, report);
console.log(`\n[qa:${suite}] wrote ${reportPath}`);

process.exit(failed ? 1 : 0);
