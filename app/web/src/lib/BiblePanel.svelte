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
	/** 챕터를 닫을 때 자동으로 돈 아웃라인 갱신의 기록 (최근 것부터) */
	type OutlineUpdate = {
		at: string; chapter: string; status: 'changed' | 'unchanged' | 'failed'; note?: string;
		changes?: { chapter: number; before: string[]; after: string[]; reason: string }[];
		dropped?: { item: string; reason: string }[];
		warnings?: string[];
	};
	let updates = $state<OutlineUpdate[]>([]);

	async function loadList() {
		const r = await api.get<{ files: string[]; warnings: string[] }>(`${w(id)}/bible`);
		files = r.files;
		warnings = r.warnings;
	}
	async function open(f: string) {
		msg = '';
		current = f;
		if (f === OUTLINE) {
			const r = await api.get<{ text: string; updates?: OutlineUpdate[] }>(`${w(id)}/outline`);
			text = r.text;
			updates = r.updates ?? [];
		} else text = (await api.get<{ text: string }>(`${w(id)}/bible/file?path=${encodeURIComponent(f)}`)).text;
		saved = text;
	}
	async function save() {
		msg = '';
		try {
			// base: 열 때 읽은 글. 그 사이에 자동 갱신이 아웃라인을 고쳤으면 서버가 덮어쓰기를 막는다
			if (current === OUTLINE) await api.put(`${w(id)}/outline`, { text, base: saved });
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
		{#if current === OUTLINE}<button onclick={() => open(OUTLINE)} title="파일에서 다시 읽습니다. 저장하지 않은 고침은 사라집니다">다시 열기</button>{/if}
	</div>
	{#if current === OUTLINE && updates.length}
		<h3>자동 갱신 기록 <span class="muted">챕터를 닫을 때 뒤 장의 항목을 지금까지의 이야기에 맞춥니다</span></h3>
		<ul class="updates">
			{#each updates as u (u.at)}
				<li>
					<b>{u.chapter}를 닫음</b>
					<span class="muted">{u.at.slice(0, 16).replace('T', ' ')} · {u.status === 'changed' ? '고침' : u.status === 'unchanged' ? '고칠 것 없음' : `실패${u.note ? `: ${u.note}` : ''}`}</span>
					{#each u.changes ?? [] as c (c.chapter)}
						<div class="change">
							{c.chapter}장: {c.reason}
							<div class="muted">이전: {c.before.join(' / ')}</div>
							<div>이후: {c.after.join(' / ')}</div>
						</div>
					{/each}
					{#each u.dropped ?? [] as d (d.item)}<div class="change">넘어온 항목을 버림: {d.item} <span class="muted">({d.reason})</span></div>{/each}
					{#each u.warnings ?? [] as wn, i (i)}<div class="change warn-line">결말과 어긋남: {wn}</div>{/each}
				</li>
			{/each}
		</ul>
	{/if}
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
	.updates {
		list-style: none;
		padding: 0;
		margin: 0;
		font-size: 12px;
	}
	.updates li {
		border-top: 1px solid var(--line);
		padding: 6px 0;
	}
	.change {
		margin: 4px 0 0 8px;
	}
	.warn-line {
		color: var(--soft);
	}
	.warn {
		color: var(--soft);
		font-size: 12px;
		padding-left: 18px;
	}
</style>
