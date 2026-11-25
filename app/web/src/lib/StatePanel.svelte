<script lang="ts">
	import { FEEDBACK_LABEL, THREAD_LABEL, type Snapshot } from './api';

	let {
		snap,
		busy,
		onthread
	}: {
		snap: Snapshot;
		busy: boolean;
		onthread: (body: { action: 'open'; description: string } | { action: 'drop' | 'reopen'; thread: string }) => Promise<unknown>;
	} = $props();

	let newThread = $state('');
	let showClosed = $state(false);
	const live = $derived(snap.threads.filter((t) => t.status === 'open' || t.status === 'advanced'));
	const done = $derived(snap.threads.filter((t) => t.status === 'resolved' || t.status === 'dropped'));
</script>

<h3>이야기 줄기 ({live.length} 열림)</h3>
{#if !snap.threads.length}<p class="muted">아직 줄기가 없습니다. 추출이 열거나 아래에서 직접 엽니다.</p>{/if}
{#each live as t (t.id)}
	<div class="thread" class:alert={t.alert} class:warn={t.warn && !t.alert}>
		<span class="badge">{t.ref}</span>
		<span>{t.description}</span>
		<div class="meta">
			<span>{THREAD_LABEL[t.status]}</span>
			<span>{t.origin === 'author' ? '작가' : '추출'}</span>
			<span>{t.idle ? `${t.idle}장면째 그대로` : '방금 움직임'}</span>
			{#if t.alert}<b>오래 멈춘 줄기</b>{/if}
			<button disabled={busy} onclick={() => onthread({ action: 'drop', thread: t.id })} title="이 줄기를 더 쓰지 않는다 (dropped)">내리기</button>
		</div>
	</div>
{/each}
<form
	class="row"
	onsubmit={(e) => {
		e.preventDefault();
		if (newThread.trim()) onthread({ action: 'open', description: newThread.trim() }).then(() => (newThread = ''));
	}}
>
	<input placeholder="새 줄기 (작가가 연다)" bind:value={newThread} disabled={busy} />
	<button disabled={busy || !newThread.trim()}>열기</button>
</form>
{#if done.length}
	<details>
		<summary class="muted">닫힌 줄기 {done.length}</summary>
		{#each done as t (t.id)}
			<div class="thread closed">
				<span class="badge">{t.ref}</span>
				<span>{t.description}</span>
				<div class="meta">
					<span>{THREAD_LABEL[t.status]}</span>
					{#if t.status === 'dropped'}<button disabled={busy} onclick={() => onthread({ action: 'reopen', thread: t.id })}>다시 열기</button>{/if}
				</div>
			</div>
		{/each}
	</details>
{/if}

<h3>이야기 시점{snap.flashback ? ' · 회상 중' : ''}</h3>
<ol class="timeline">
	{#each snap.timeline as m (m.id)}
		<li class:current={m.current}>
			<span>{m.label}</span>
			{#if m.scenes.length}<span class="muted">장면 {m.scenes.join(', ')}</span>{/if}
		</li>
	{/each}
</ol>

<h3>엔티티 ({snap.entities.length})</h3>
<p class="ents">{#each snap.entities as e (e.id)}<span class="badge" title={`${e.kind} · ${e.origin}`}>{e.name}</span>{/each}</p>

{#if snap.extras?.length}
	<h3>엑스트라 명부 ({snap.extras.length}) <span class="muted">작품 설정에 없이 본문에서 생긴 인물</span></h3>
	<table>
		<tbody>
			{#each snap.extras as x (x.id)}
				<tr>
					<td>{x.name}</td>
					<td>{x.role ?? '역할 기록 없음'}</td>
					<td class="muted">{x.count === 0 ? '언급만 됨' : x.count === 1 ? `장면 ${x.first}` : `${x.count}번 · 장면 ${x.first}~${x.last}`}</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}

<h3>현행 사실 ({snap.facts.length})</h3>
<table>
	<tbody>
		{#each snap.facts as f (f.id)}
			<tr><td>{f.subject}</td><td>{f.attr}</td><td>{f.value}</td><td class="muted">{f.category} · {f.origin}</td></tr>
		{/each}
	</tbody>
</table>

<h3>인물의 진술 ({snap.claims.length}) <span class="muted">확인되지 않은 말·글·생각</span></h3>
<table>
	<tbody>
		{#each snap.claims as c (c.id)}
			<tr title={c.quote ?? ''}><td>{c.speaker || '누군가'}의 {c.source === 'document' ? '글' : c.source === 'thought' ? '생각' : '말'}</td><td>{c.subject} · {c.attr}</td><td>{c.value}</td></tr>
		{/each}
	</tbody>
</table>

{#if snap.closed.length}
	<label class="muted"><input type="checkbox" bind:checked={showClosed} /> 지난 사실 {snap.closed.length} 보기</label>
	{#if showClosed}
		<table>
			<tbody>
				{#each snap.closed as f (f.id)}
					<tr class="muted"><td>{f.subject}</td><td>{f.attr}</td><td>{f.value}</td><td>{f.refuted ? '거짓으로 밝혀짐' : '지난 값'}</td></tr>
				{/each}
			</tbody>
		</table>
	{/if}
{/if}

<h3>기록</h3>
<p class="muted">글자당 토큰 {snap.tokens.coefficient} (사용량으로 보정) · 조립 체크포인트 {snap.tokens.checkpoints}개</p>
{#if snap.feedback.length}
	<details>
		<summary class="muted">피드백 기록 최근 {snap.feedback.length}건 (기록만 합니다)</summary>
		<ul class="fb">
			{#each snap.feedback as f, i (i)}
				<li><span class="badge">{FEEDBACK_LABEL[f.kind] ?? f.kind}</span>{f.detail ?? ''} <span class="muted">{f.at.slice(5, 16).replace('T', ' ')}</span></li>
			{/each}
		</ul>
	</details>
{/if}

<style>
	h3 {
		font-size: 13px;
		margin: 12px 0 6px;
	}
	.thread {
		border-top: 1px solid var(--line);
		padding: 6px 0;
		font-size: 13px;
	}
	.thread.warn {
		background: var(--accent-weak);
	}
	.thread.alert {
		background: var(--hard-weak);
	}
	.thread.closed {
		opacity: 0.7;
	}
	.meta {
		display: flex;
		gap: 8px;
		align-items: center;
		font-size: 12px;
		color: var(--muted);
		margin-top: 2px;
		flex-wrap: wrap;
	}
	.meta b {
		color: var(--hard);
	}
	.meta button {
		margin-left: auto;
		font-size: 12px;
	}
	.row {
		display: flex;
		gap: 6px;
		margin: 6px 0;
	}
	.row input {
		flex: 1;
	}
	.badge {
		background: var(--accent-weak);
		border-radius: 4px;
		padding: 0 6px;
		margin-right: 4px;
		font-size: 12px;
	}
	.ents {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.timeline {
		font-size: 12px;
		padding-left: 18px;
		margin: 0;
	}
	.timeline li {
		display: flex;
		gap: 8px;
	}
	.timeline li.current span:first-child {
		font-weight: 600;
		color: var(--accent);
	}
	table {
		font-size: 12px;
		border-collapse: collapse;
		width: 100%;
	}
	td {
		border-top: 1px solid var(--line);
		padding: 3px 4px;
		vertical-align: top;
	}
	.fb {
		font-size: 12px;
		padding-left: 16px;
	}
</style>
