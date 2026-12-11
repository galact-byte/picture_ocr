import { runBrowserCases } from './browser-cases-harness.mjs';

const args = process.argv.slice(2);
if (args.some(arg => !['--runtime', '--ui'].includes(arg)) || args.length > 1) throw new Error('不支持的备份验证参数。无参数检查格式/仓库，--runtime 检查调度/恢复事务，--ui 检查实际构建页面。');
if (args.includes('--ui')) {
  process.argv.push('--backup');
  await import('./verify-archive-ui.mjs');
} else {
  await runBrowserCases(args.includes('--runtime') ? 'scripts/backup-runtime-cases.mjs' : 'scripts/backup-browser-cases.mjs', {
    profileRoot: '.trellis/.runtime/backup-cases',
  });
}
