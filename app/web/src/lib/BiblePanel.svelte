<script lang="ts">
	import { api, w } from './api';

	let { id, busy }: { id: string; busy: boolean } = $props();

	let files = $state<string[]>([]);
	let warnings = $state<string[]>([]);
	let current = $state('');
	let text = $state('');
	let saved = $state('');
	let msg = $state('');
	let newName = $state('');
	const OUTLINE = '(아웃라인)';

	async function loadList() {
		const r = await api.get<{ files: string[]; warnings: string[] }>(`${w(id)}/bible`);
		files = r.files;
		warnings = r.warnings;
	}
	async function open(f: string) {
		msg = '';
		current = f;
		text = f === OUTLINE
			? (await api.get<{ text: string }>(`${w(id)}/outline`)).text
			: (await api.get<{ text: string }>(`${w(id)}/bible/file?path=${encodeURIComponent(f)}`)).text;
		saved = text;
	}
	async function save() {
		msg = '';
		try {
			if (current === OUTLINE) await api.put(`${w(id)}/outline`, { text });
			else {
				const r = await api.put<{ warnings: string[] }>(`${w(id)}/bible/file?path=${encodeURIComponent(current)}`, { text });
				warnings = r.warnings;
			}
			saved = text;
			msg = '저장했습니다. 다음 장면부터 반영됩니다';
			await loadList();
		} catch (e) {
			msg = (e as Error).message;
		}
	}
	function newEntity() {
		const name = newName.trim();
		if (!name) return;
		const file = `entities/${name.replace(/\.md$/, '')}.md`;
		current = file;
		text = `---\nid: ent_${name}\nname: ${name}\nkind: person\naliases: []\n---\n설명 문단.\n\n## 특성\n- 성격: \n\n## 상태\n- 현재 위치: \n`;
		saved = '';
		newName = '';
	}
	loadList();
</script>

<div class="files">
	<button class:on={current === OUTLINE} onclick={() => open(OUTLINE)}>{OUTLINE}</button>
	{#each files as f (f)}
		<button class:on={current === f} onclick={() => open(f)}>{f}</button>
	{/each}
</div>
<div class="row">
	<input placeholder="새 엔티티 파일 이름 (영문)" bind:value={newName} />
	<button onclick={newEntity}>새 엔티티</button>
</div>

{#if warnings.length}
	<ul class="warn">{#each warnings as wn, i (i)}<li>{wn}</li>{/each}</ul>
{/if}

{#if current}
	<h3>{current}{text !== saved ? ' *' : ''}</h3>
	<textarea rows="22" bind:value={text} spellcheck="false"></textarea>
	<div class="row">
		<button class="primary" disabled={busy || text === saved} onclick={save}>저장</button>
		{#if busy}<span class="muted">실행 중에는 저장할 수 없습니다</span>{/if}
		{#if msg}<span class="muted">{msg}</span>{/if}
	</div>
{/if}

<style>
	.files {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
		margin-bottom: 8px;
	}
	.files button {
		font-size: 12px;
	}
	.files .on {
		border-color: var(--accent);
		background: var(--accent-weak);
	}
	h3 {
		font-size: 13px;
		margin: 10px 0 4px;
	}
	textarea {
		font-family: ui-monospace, Consolas, monospace;
		font-size: 13px;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
		margin: 6px 0;
	}
	.warn {
		color: var(--soft);
		font-size: 12px;
		padding-left: 18px;
	}
</style>
