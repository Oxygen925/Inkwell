import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

const runtime = `http://127.0.0.1:${(globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.HARNESS_PORT ?? 8787}`;

export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			// 화면은 정적 SPA로 빌드하고 런타임 서버가 내보낸다
			adapter: adapter({ fallback: '200.html' })
		})
	],
	server: {
		host: '127.0.0.1',
		port: 5173,
		proxy: { '/api': { target: runtime, changeOrigin: true } }
	}
});
