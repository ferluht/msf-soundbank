import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
// one self-contained index.html: JS and CSS inlined, so it opens from file:// with no server
const singleFile = (): Plugin => ({
  name: 'single-file', enforce: 'post',
  transformIndexHtml: { order: 'post', handler(html, ctx) {
    const b = ctx.bundle!;
    for (const [name, c] of Object.entries(b)) {
      if (c.type === 'chunk' && c.isEntry) {
        html = html.replace(new RegExp(`<script[^>]*src="[^"]*${c.fileName.split('/').pop()}"[^>]*></script>`), () => '');
        html = html.replace('</body>', () => `<script type="module">${c.code.replace(/<\/script/g, '<\\/script')}</script>\n</body>`);
        delete b[name];
      } else if (c.type === 'asset' && name.endsWith('.css')) {
        html = html.replace(new RegExp(`<link[^>]*href="[^"]*${c.fileName.split('/').pop()}"[^>]*>`), () => `<style>${c.source}</style>`);
        delete b[name];
      }
    }
    return html;
  } },
});
export default defineConfig({
  plugins: [singleFile()],
  base: './',
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
      },
    },
  },
  worker: { format: 'es' },
  preview: { allowedHosts: ['.trycloudflare.com'] },
});
