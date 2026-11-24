<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api, REASON_LABEL, w, type Snapshot, type TraceEvent, type WorkConfig } from '#lib/api.ts';
	import BiblePanel from '#lib/BiblePanel.svelte';
	import RunPanel from '#lib/RunPanel.svelte';
	import SceneCard from '#lib/SceneCard.svelte';
	import SettingsPanel from '#lib/SettingsPanel.svelte';
	import StatePanel from '#lib/StatePanel.svelte';

	const id = $derived(page.params.id ?? '');
	let snap = $state<Snapshot>();
	let error = $state('');
	let notice = $state('');
	let tab = $state<'run' | 'queue' | 'state' | 'bible' | 'settings'>('run');
	let logs = $state<string[]>([]);
	let draft = $state({ label: '', text: '' });
	let showTags = $state(false);
	let connected = $state(false);
	// 실행 탭의 모델 선택과 호출 상한. 리롤도 같은 값을 쓴다
	let backend = $state('');
	let maxCalls = $state(30);
	let editing = $state('');
	const threadAlerts = $derived(snap?.threads.filter((t) => t.alert).length ?? 0);

	async function refresh() {
		try {
			snap = await api.get<Snapshot>(w(id));
			error = '';
		} catch (e) {
			error = (e as Error).message;
		}
	}

	function apply(e: TraceEvent) {
		switch (e.type) {
			case 'log':
				logs.push(e.text);
				if (logs.length > 1500) logs.splice(0, logs.length - 1500);
				break;
			case 'draft.reset':
				draft = { label: e.label, text: '' };
				break;
			case 'llm.delta':
				draft.text += e.text;
				break;
			case 'run.started':
				logs = [];
				draft = { label: '', text: '' };
				refresh();
				break;
			case 'node.accepted':
			case 'tree.changed':
			case 'run.waiting':
			case 'run.stopped':
			case 'run.finished':
				refresh();
				break;
		}
	}

	$effect(() => {
		const wid = id;
		// 확정 전 초안이 있으면 초안 화면으로 보낸다 (초안이 없으면 404라 그대로 둔다)
		api
			.get<{ finalized?: string }>(`${w(wid)}/draft`)
			.then((d) => {
				if (!d.finalized) goto(`/w/${encodeURIComponent(wid)}/draft`, { replaceState: true });
			})
			.catch(() => {});
		refresh();
		const es = new EventSource(`/api${w(wid)}/events`);
		es.onopen = () => (connected = true);
		es.onerror = () => (connected = false);
		es.onmessage = (m) => {
			const e = JSON.parse(m.data) as TraceEvent;
			if (e.type === 'hello') {
				logs = [];
				draft = { label: '', text: '' };
				for (const h of e.history) apply(h);
			} else apply(e);
		};
		return () => es.close();
	});

	async function act(fn: () => Promise<unknown>, okMsg = '') {
		error = '';
		notice = '';
		try {
			await fn();
			if (okMsg) notice = okMsg;
			await refresh();
		} catch (e) {
			error = (e as Error).message;
		}
	}

	const busy = $derived(!!snap?.running);
	const flaggedCount = $derived(snap?.scenes.reduce((s: number, x) => s + x.flagged.length, 0) ?? 0);

	async function exportMs() {
		const r = await api.post<{ written: string[]; conflicts: string[]; imported: { changed: number; problems: string[] } }>(`${w(id)}/export`);
		notice = [
			r.imported.changed ? `외부 편집 ${r.imported.changed}건을 먼저 들였습니다.` : '',
			`내보냄 ${r.written.length}개 파일`,
			r.conflicts.length ? `충돌 사본 ${r.conflicts.length}개 (.new.md)` : '',
			...r.imported.problems
		].filter(Boolean).join(' · ');
	}
	async function importMs() {
		const r = await api.post<{ changed: number; problems: string[] }>(`${w(id)}/import`);
		notice = [`들인 장면 ${r.changed}개`, ...r.problems].join(' · ');
	}
</script>

<div class="top">
	<a href="/">← 작품</a>
	<h1>{snap?.config.title ?? id}</h1>
	<span class="dot" class:on={connected} title={connected ? '런타임 연결됨' : '런타임 연결 끊김'}></span>
	{#if snap?.running}<span class="status run">실행 중</span>{:else if snap?.gate}<span class="status wait">게이트: {snap.gate.label}</span>{/if}
	<span class="spacer"></span>
	<label class="muted"><input type="checkbox" bind:checked={showTags} /> 화자 표식</label>
	<button disabled={busy} onclick={() => act(exportMs)}>manuscript 내보내기</button>
	<button disabled={busy} onclick={() => act(importMs)}>외부 편집 들이기</button>
</div>
{#if error}<p class="err bar">{error}</p>{/if}
{#if notice}<p class="muted bar">{notice}</p>{/if}
{#if snap?.warnings.length}<p class="bar warn">{snap.warnings.join(' · ')}</p>{/if}

{#if snap}
	<div class="layout">
		<main>
			{#each snap.scenes as s, i (s.id)}
				{#if i === 0 || snap.scenes[i - 1]?.chapter !== s.chapter}<h2 class="chapter">{s.chapter ?? 'ch1'}</h2>{/if}
				<SceneCard
					scene={s}
					index={i}
					{busy}
					{showTags}
					isHead={s.id === snap.head}
					onedit={(body) => act(() => api.post(`${w(id)}/edit`, { node: s.id, body }), '고쳤습니다. 상태는 다음 실행이나 상태 갱신에서 반영됩니다')}
					onreroll={() => {
						tab = 'run';
						act(() => api.post(`${w(id)}/reroll`, { node: s.id, backend: backend || undefined, maxCalls }));
					}}
					onrewind={() => act(() => api.post(`${w(id)}/rewind`, { node: s.id }))}
					onchoose={(node) => act(() => api.post(`${w(id)}/choose`, { node }))}
					onclear={(finding) => act(() => api.post(`${w(id)}/clear`, { node: s.id, finding }))}
					onreextract={() => {
						tab = 'run';
						act(() => api.post(`${w(id)}/reextract`, { node: s.id, backend: backend || undefined, maxCalls }));
					}}
				/>
			{/each}
			{#if !snap.scenes.length}<p class="muted">장면이 없습니다. 오른쪽에서 실행하세요.</p>{/if}
		</main>

		<aside>
			<nav>
				<button class:on={tab === 'run'} onclick={() => (tab = 'run')}>실행</button>
				<button class:on={tab === 'queue'} onclick={() => (tab = 'queue')}>검토 {snap.queue.length ? `(${snap.queue.length})` : ''}</button>
				<button class:on={tab === 'state'} onclick={() => (tab = 'state')} title={threadAlerts ? `오래 멈춘 줄기 ${threadAlerts}` : ''}>상태{threadAlerts ? ` ⚠${threadAlerts}` : ''}</button>
				<button class:on={tab === 'bible'} onclick={() => (tab = 'bible')}>bible</button>
				<button class:on={tab === 'settings'} onclick={() => (tab = 'settings')}>설정</button>
			</nav>
			{#if flaggedCount && tab === 'run'}<p class="muted">남은 hard 검출 {flaggedCount}건이 원고에 표시되어 있습니다.</p>{/if}

			{#if tab === 'run'}
				<RunPanel
					bind:backend
					bind:maxCalls
					{snap}
					{draft}
					{logs}
					onstart={(o) => act(() => api.post(`${w(id)}/runs`, o))}
					onstop={() => act(() => api.post(`${w(id)}/stop`))}
					onresume={(run, o) => act(() => api.post(`${w(id)}/runs/${run}/resume`, o))}
					onapprove={(kind, target, decision) => act(() => api.post(`${w(id)}/approve`, { kind, target, decision }))}
				/>
			{:else if tab === 'queue'}
				{#if !snap.queue.length}<p class="muted">검토 대기가 없습니다.</p>{/if}
				{#each snap.queue as q (q.opId)}
					<div class="q">
						<span class="badge">{REASON_LABEL[q.reason] ?? q.reason}</span>
						<span>{q.text}</span>
						<div class="row">
							<button class="primary" onclick={() => act(() => api.post(`${w(id)}/decide`, { opId: q.opId, decision: 'approve' }))}>승인</button>
							<button onclick={() => act(() => api.post(`${w(id)}/decide`, { opId: q.opId, decision: 'reject' }))}>기각</button>
							{#if q.editable}
								<button onclick={() => (editing = editing === q.opId ? '' : q.opId)}>고쳐 승인</button>
							{/if}
						</div>
						{#if editing === q.opId}
							<form
								class="row"
								onsubmit={(e) => {
									e.preventDefault();
									const value = (new FormData(e.currentTarget).get('value') as string).trim();
									if (value) act(() => api.post(`${w(id)}/decide`, { opId: q.opId, decision: 'edit', patch: { value } })).then(() => (editing = ''));
								}}
							>
								<input name="value" value={q.value} aria-label="고친 값" />
								<button class="primary">이 값으로 승인</button>
							</form>
						{/if}
					</div>
				{/each}
			{:else if tab === 'state'}
				<StatePanel {snap} {busy} onthread={(b) => act(() => api.post(`${w(id)}/thread`, b))} />
			{:else if tab === 'bible'}
				<BiblePanel {id} {busy} />
			{:else}
				{#key snap.config}
					<SettingsPanel config={snap.config} {busy} onsave={async (c: WorkConfig) => { await api.put(`${w(id)}/config`, c); notice = '설정을 저장했습니다'; await refresh(); }} />
				{/key}
			{/if}
		</aside>
	</div>
{:else if error}
	<!-- bible을 읽지 못하면 원고를 그릴 수 없다. bible만 고칠 수 있게 연다 -->
	<div class="recover">
		<BiblePanel {id} busy={false} />
		<button onclick={refresh}>다시 읽기</button>
	</div>
{:else}
	<p class="muted bar">불러오는 중…</p>
{/if}

<style>
	.recover {
		max-width: 760px;
		margin: 16px auto;
		padding: 0 16px;
	}
	.top {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 16px;
		border-bottom: 1px solid var(--line);
		background: var(--panel);
		position: sticky;
		top: 0;
		z-index: 2;
		flex-wrap: wrap;
	}
	h1 {
		font-size: 17px;
		margin: 0;
	}
	.spacer {
		flex: 1;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--hard);
	}
	.dot.on {
		background: var(--ok);
	}
	.status {
		font-size: 12px;
		border-radius: 4px;
		padding: 1px 8px;
	}
	.status.run {
		background: var(--accent-weak);
		color: var(--accent);
	}
	.status.wait {
		background: var(--hard-weak);
		color: var(--hard);
	}
	.bar {
		margin: 8px 16px;
	}
	.warn {
		color: var(--soft);
		font-size: 12px;
	}
	.layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 420px;
		gap: 16px;
		padding: 16px;
		align-items: start;
	}
	@media (max-width: 960px) {
		.layout {
			grid-template-columns: 1fr;
		}
	}
	main {
		max-width: 760px;
		width: 100%;
		margin: 0 auto;
	}
	.chapter {
		font-size: 14px;
		color: var(--muted);
		margin: 18px 0 8px;
	}
	aside {
		position: sticky;
		top: 64px;
		max-height: calc(100vh - 80px);
		overflow: auto;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 12px;
	}
	nav {
		display: flex;
		gap: 4px;
		margin-bottom: 12px;
		flex-wrap: wrap;
	}
	nav .on {
		border-color: var(--accent);
		background: var(--accent-weak);
	}
	.q {
		border-top: 1px solid var(--line);
		padding: 8px 0;
		font-size: 13px;
	}
	.row {
		display: flex;
		gap: 6px;
		margin-top: 4px;
	}
	.badge {
		background: var(--accent-weak);
		border-radius: 4px;
		padding: 0 6px;
		margin-right: 4px;
		font-size: 12px;
	}
	.q input {
		flex: 1;
	}
</style>
