// Windows 便携版打包：release/tiyan-v<version>-win64/ + .zip
// 用法：先 npm ci && npm run build，再 npm run release:win
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
const version = String(pkg.version || '0.1.0');
const folderName = `tiyan-v${version}-win64`;
const releaseRoot = path.join(root, 'release');
const stage = path.join(releaseRoot, folderName);
const zipPath = path.join(releaseRoot, `${folderName}.zip`);

function fail(msg) {
  console.error(`\n[release] ${msg}`);
  process.exit(1);
}

function copy(relSrc, relDest = relSrc) {
  const src = path.join(root, relSrc);
  const dest = path.join(stage, relDest);
  if (!fs.existsSync(src)) fail(`缺少文件：${relSrc}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

// 1) 前置检查（必须先完成构建，且 runtime/node.exe 就位）
const required = [
  'apps/server/dist/index.js',
  'apps/web/dist/index.html',
  'packages/shared/dist/index.js',
  'packages/shared/package.json',
  'runtime/node.exe',
  'guardian.mjs',
  'start.ps1',
  'stop.ps1',
];
for (const rel of required) {
  if (!fs.existsSync(path.join(root, rel))) {
    fail(`缺少 ${rel}。请先执行 npm run build；runtime/node.exe 需为 Node 24 Windows 运行时。`);
  }
}

// 2) 清理并组装便携版目录
fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(zipPath, { force: true });
fs.mkdirSync(stage, { recursive: true });

copy('apps/server/dist');
copy('apps/server/package.json');
copy('apps/web/dist');
copy('apps/web/package.json');
copy('packages/shared/dist');
copy('packages/shared/package.json');
copy('runtime/node.exe');

for (const rel of [
  'guardian.mjs',
  'start.ps1',
  'stop.ps1',
  'start-guardian.vbs',
  '启动题砚.vbs',
  '停止题砚.cmd',
  'install-autostart.ps1',
  'install-task.bat',
  'setup-autostart.py',
  'launch_detached.py',
  'package.json',
  'LICENSE',
  'README.md',
]) {
  copy(rel);
}
copy('docs/screenshots');

// 3) 只打包服务端运行所需的生产依赖闭包（不包含 devDependencies、web 打包依赖、测试与源码）
const listing = execSync('npm ls -w apps/server --omit=dev --parseable --all', {
  cwd: root,
  encoding: 'utf-8',
});
const nodeModulesRoot = path.join(root, 'node_modules');
const depDirs = listing
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean)
  .map((abs) => path.relative(nodeModulesRoot, abs).split(path.sep).join('/'))
  .filter(
    (rel) =>
      rel &&
      !rel.startsWith('..') &&
      rel !== '@tiyan/server' &&
      rel !== '@tiyan/shared' &&
      rel !== '@tiyan/web',
  )
  .sort((a, b) => a.length - b.length);

for (const rel of depDirs) {
  copy(`node_modules/${rel}`, `node_modules/${rel}`);
}
// workspaces 里的 @tiyan/shared 在发布包中实体化（不依赖软链）
fs.mkdirSync(path.join(stage, 'node_modules', '@tiyan', 'shared'), { recursive: true });
copy('packages/shared/package.json', 'node_modules/@tiyan/shared/package.json');
copy('packages/shared/dist', 'node_modules/@tiyan/shared/dist');

// 4) 给非技术用户的一页纸说明
fs.writeFileSync(
  path.join(stage, '使用说明.txt'),
  [
    `题砚 TiYan v${version}（Windows 便携版）`,
    '',
    '1. 解压后，双击「启动题砚.vbs」，浏览器会自动打开 http://127.0.0.1:3099/',
    '2. 第一次使用可在首页点「一键载入示范题册（12 题）」体验；要导入自己的题库请点「导入题库」。',
    '3. 要用 AI 解析 / 问 AI / 冲突复核：到「书案设置 → 模型」添加一个 OpenAI 兼容模型（填写 Base URL、API Key、模型名）。',
    '   API Key 只保存在本机 data\\tiyan.db，不会上传到任何服务器。',
    '4. 你的题库、作答、错题、备份都在当前目录的 data\\ 文件夹里；换电脑时整目录复制即可。',
    '5. 停止服务：双击「停止题砚.cmd」。',
    '6. 不需要登录，也不要将 3099 端口直接暴露到公网；本应用面向单人本地使用。',
    '7. 如系统提示脚本来源不安全：右键文件 → 属性 → 勾选「解除锁定」后再运行。',
    '',
    '常见问题与开发说明见 README.md；许可证见 LICENSE（MIT）。',
  ].join('\r\n'),
  'utf-8',
);

// 5) 压缩（Windows 自带 bsdtar 优先；失败则回退 JSZip）
let zipped = false;
const tarExe = 'C:/Windows/System32/tar.exe';
if (fs.existsSync(tarExe)) {
  const res = spawnSync(tarExe, ['-a', '-c', '-f', zipPath, '-C', releaseRoot, folderName], {
    stdio: 'inherit',
  });
  zipped = res.status === 0 && fs.existsSync(zipPath);
}
if (!zipped) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const addDir = (dir, relBase) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = `${relBase}/${ent.name}`;
      if (ent.isDirectory()) addDir(full, rel);
      else zip.file(rel, fs.readFileSync(full));
    }
  };
  addDir(stage, folderName);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  fs.writeFileSync(zipPath, buf);
}

const sizeMb = (fs.statSync(zipPath).size / 1024 / 1024).toFixed(1);
console.log(`\n[release] 便携版目录：${stage}`);
console.log(`[release] 发布压缩包：${zipPath}（${sizeMb} MB）`);
