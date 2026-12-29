const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const buildDir = path.join(root, 'build');
const seaConfigPath = path.join(buildDir, 'local-import-agent-sea-config.json');
const blobPath = path.join(buildDir, 'local-import-agent.blob');
const exePath = path.join(buildDir, 'local-import-agent.exe');
const sentinelFuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

if (process.platform !== 'win32') {
  console.log('跳过 Windows 本地小助手打包：当前不是 Windows 环境');
  process.exit(0);
}

fs.mkdirSync(buildDir, { recursive: true });
fs.rmSync(exePath, { force: true });
fs.rmSync(blobPath, { force: true });

fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: 'scripts/local-import-agent.js',
      output: 'build/local-import-agent.blob',
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2,
  ),
);

execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
  cwd: root,
  stdio: 'inherit',
});

fs.copyFileSync(process.execPath, exePath);

const postjectCli = require.resolve('postject/dist/cli.js');
execFileSync(
  process.execPath,
  [
    postjectCli,
    exePath,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse',
    sentinelFuse,
  ],
  { cwd: root, stdio: 'inherit' },
);

fs.rmSync(seaConfigPath, { force: true });
fs.rmSync(blobPath, { force: true });

const sizeMb = (fs.statSync(exePath).size / 1024 / 1024).toFixed(1);
console.log(`已生成：${exePath}（${sizeMb} MB）`);
