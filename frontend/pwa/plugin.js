import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Writes /sw.js at the end of a build, with the names of the files this build made. */
export default function serviceWorker() {
  return {
    name: 'courthub-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(options, bundle) {
      const files = Object.values(bundle);
      const chunk = name => bundle[name];
      const shell = new Set();
      const need = name => {
        if (shell.has(name) || !chunk(name)) return;
        shell.add(name);
        chunk(name).imports?.forEach(need);
        chunk(name).viteMetadata?.importedCss?.forEach(c => shell.add(c));
      };
      files.filter(f => f.isEntry).forEach(f => need(f.fileName));
      const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
      const version = createHash('sha256').update(source).update(files.map(f => f.fileName).sort().join()).digest('hex').slice(0, 12);
      const build = JSON.stringify({ version, shell: [...shell].map(f => `/${f}`) });
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replace('self.__BUILD__', () => build) });
    },
  };
}
