<script lang="ts">
	import { goto } from '$app/navigation';
	import { api, w } from '#lib/api.ts';

	let works = $state<{ id: string; title: string; drafting?: boolean }[]>([]);
	let error = $state('');
	let newId = $state('');
	let sample = $state(true);
	let loaded = $state(false);
	// 초안 만들기 (8부 7절): 전제를 받아 새 작품을 만들고 초안 화면으로 간다
	let showDraft = $state(false);
	let d = $state({ id: '', premise: '', title: '', genre: '', pov: '' });

	async function load() {
		try {
			works = await api.get('/works');
		} catch (e) {
			error = `런타임에 연결하지 못했습니다: ${(e as Error).message}`;
		}
		loaded = true;
	}
	load();

	const href = (wk: { id: string; drafting?: boolean }) => `/w/${encodeURIComponent(wk.id)}${wk.drafting ? '/draft' : ''}`;

	async function create() {
		error = '';
		try {
			await api.post('/works', { id: newId.trim(), sample });
			goto(`/w/${encodeURIComponent(newId.trim())}`);
		} catch (e) {
			error = (e as Error).message;
		}
	}

	async function startDraft() {
		error = '';
		const wid = d.id.trim();
		try {
			await api.post(`${w(wid)}/draft`, { premise: d.premise.trim(), title: d.title.trim(), genre: d.genre.trim(), pov: d.pov.trim() });
			goto(`/w/${encodeURIComponent(wid)}/draft`);
		} catch (e) {
			error = (e as Error).message;
		}
	}
</script>

<main>
	<h1>작품</h1>
	{#if error}<p class="err">{error}</p>{/if}
	{#if loaded && !works.length}<p class="muted">작품이 없습니다. 아래에서 만드세요.</p>{/if}
	<ul>
		{#each works as wk (wk.id)}
			<li>
				<a href={href(wk)}>{wk.title || wk.id}</a>
				<span class="muted">{wk.id}</span>
				{#if wk.drafting}<span class="badge">초안 중</span>{/if}
			</li>
		{/each}
	</ul>
	<form
		onsubmit={(e) => {
			e.preventDefault();
			create();
		}}
	>
		<input placeholder="새 작품 id (예: lighthouse)" bind:value={newId} required />
		<label><input type="checkbox" bind:checked={sample} /> 등대 예제로 시작</label>
		<button class="primary" disabled={!newId.trim()}>만들기</button>
		<button type="button" onclick={() => (showDraft = !showDraft)}>초안 만들기…</button>
	</form>

	{#if showDraft}
		<form
			class="draft"
			onsubmit={(e) => {
				e.preventDefault();
				startDraft();
			}}
		>
			<h2>초안 만들기</h2>
			<p class="muted">전제 한두 줄로 시작합니다. AI가 단계마다 설정을 만들고, 고르고 고친 뒤 승인합니다.</p>
			<label>작품 id <input bind:value={d.id} placeholder="영문, 숫자, 한글, -, _" required /></label>
			<label>전제 <textarea rows="3" bind:value={d.premise} placeholder="예: 폐업을 앞둔 동네 목욕탕의 마지막 한 달" required></textarea></label>
			<label>제목 (비워도 됩니다) <input bind:value={d.title} /></label>
			<label>장르 (비워도 됩니다) <input bind:value={d.genre} /></label>
			<label>시점 (비워도 됩니다) <input bind:value={d.pov} placeholder="예: 주인공 1인칭" /></label>
			<button class="primary" disabled={!d.id.trim() || !d.premise.trim()}>시작</button>
		</form>
	{/if}

	<p class="tools"><a href="/lab">문체 실험</a> <span class="muted">하네스 기본 집필 원칙의 두 안을 같은 장면으로 견줍니다</span></p>
</main>

<style>
	main {
		max-width: 640px;
		margin: 40px auto;
		padding: 0 16px;
	}
	ul {
		padding-left: 18px;
	}
	li {
		margin: 6px 0;
	}
	form {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
		margin-top: 24px;
	}
	.draft {
		display: block;
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 12px 16px;
		background: var(--panel);
	}
	.draft h2 {
		font-size: 15px;
		margin: 0 0 4px;
	}
	.draft label {
		display: block;
		margin: 8px 0;
	}
	.draft input {
		width: 100%;
		box-sizing: border-box;
	}
	.tools {
		margin-top: 32px;
		padding-top: 12px;
		border-top: 1px solid var(--line);
	}
	.badge {
		font-size: 11px;
		border-radius: 4px;
		padding: 0 6px;
		background: var(--accent-weak);
		color: var(--accent);
	}
</style>
