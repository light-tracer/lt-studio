const target = process.env.RELEASE_REPOSITORY;
if (target && !/^[\w.-]+\/[\w.-]+$/.test(target)) throw Error('Expected owner/repository');
const [owner, repo] = (target || '').split('/');

module.exports = {
  appId: 'org.lighttracer.studio',
  productName: 'LT Studio',
  directories: { output: 'release' },
  artifactName: 'LT-Studio-${version}-${os}-${arch}.${ext}',
  files: [
    'dist/*.js',
    'dist/preload.cjs',
    'src/index.html',
    'src/ui.css',
    'sample/static/**/*',
    'sample/cta.html',
    'sample/welcome.html',
  ],
  extraResources: [{ from: 'dist/lt-studio-mcp.cjs', to: 'lt-studio-mcp.cjs' }],
  publish: target ? { provider: 'github', owner, repo } : null,
  win: { target: 'nsis', forceCodeSigning: !!process.env.WIN_CSC_LINK },
};
