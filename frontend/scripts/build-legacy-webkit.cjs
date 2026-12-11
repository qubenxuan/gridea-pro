const { execFileSync } = require('child_process');

console.log('[wails build] running vite build...');
execFileSync('npx', ['vite', 'build'], {
  stdio: 'inherit',
  cwd: process.cwd(),
});

console.log('[wails build] patching CSS colors for old WebKit...');
execFileSync(process.execPath, ['scripts/patch-legacy-css.cjs'], {
  stdio: 'inherit',
  cwd: process.cwd(),
});
