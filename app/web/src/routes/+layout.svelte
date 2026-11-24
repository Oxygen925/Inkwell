<script lang="ts">
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>서사 하네스</title>
</svelte:head>

{@render children()}

<style>
	:global(:root) {
		--bg: #f7f6f3;
		--panel: #ffffff;
		--text: #1f1f1f;
		--muted: #6b6b6b;
		--line: #e2dfd8;
		--accent: #2f5d8a;
		--accent-weak: #e6eef6;
		--hard: #b3261e;
		--hard-weak: #fbe9e7;
		--soft: #8a6d1f;
		--ok: #2e7d32;
		--font: 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', system-ui, sans-serif;
		--serif: 'Noto Serif KR', 'Nanum Myeongjo', 'Batang', serif;
		color-scheme: light;
	}
	@media (prefers-color-scheme: dark) {
		:global(:root) {
			--bg: #17181a;
			--panel: #202225;
			--text: #e8e6e3;
			--muted: #9a9a9a;
			--line: #34363a;
			--accent: #7fb0e0;
			--accent-weak: #22303d;
			--hard: #ef8a80;
			--hard-weak: #3a2422;
			--soft: #d9b65e;
			--ok: #7cc47f;
			color-scheme: dark;
		}
	}
	:global(body) {
		margin: 0;
		background: var(--bg);
		color: var(--text);
		font-family: var(--font);
		font-size: 14px;
		line-height: 1.55;
	}
	:global(button) {
		font: inherit;
		border: 1px solid var(--line);
		background: var(--panel);
		color: var(--text);
		border-radius: 6px;
		padding: 4px 10px;
		cursor: pointer;
	}
	:global(button:hover:not(:disabled)) {
		border-color: var(--accent);
	}
	:global(button:disabled) {
		opacity: 0.5;
		cursor: default;
	}
	:global(button.primary) {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--panel);
	}
	:global(button.danger) {
		color: var(--hard);
	}
	:global(input, select, textarea) {
		font: inherit;
		color: var(--text);
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 4px 8px;
	}
	:global(textarea) {
		width: 100%;
		box-sizing: border-box;
		resize: vertical;
	}
	:global(a) {
		color: var(--accent);
	}
	:global(.muted) {
		color: var(--muted);
	}
	:global(.err) {
		color: var(--hard);
	}
</style>
