<script lang="ts">
	import { STOP_LABEL, type Gate, type RunRecord, type Snapshot } from './api';

	let {
		snap,
		draft,
		logs,
		onstart,
		onstop,
		onresume,
		onapprove,
		backend = $bindable(''),
		maxCalls = $bindable(30)
	}: {
		backend?: string;
		maxCalls?: number;
		snap: Snapshot;
		draft: { label: string; text: string };
		logs: string[];
		onstart: (o: Record<string, unknown>) => void;
		onstop: () => void;
		onresume: (run: string, o: Record<string, unknown>) => void;
		onapprove: (kind: 'contract' | 'chapter' | 'outline', target: string, decision: 'approve' | 'reject') => Promise<unknown>;
	} = $props();

	let count = $state(1);
	let direction = $state('');
	let logEl = $state<HTMLElement>();
	let draftEl = $state<HTMLElement>();

	const opts = () => ({
		count,
		direction: direction.trim() || undefined,
		backend: backend || undefined,
		maxCalls
	});
	const latest = $derived<RunRecord | undefined>(snap.runs[0]);
	const resumable = $derived(!snap.running && latest && (latest.status === 'waiting' || latest.status === 'stopped') ? latest : undefined);
	const gate = $derived<Gate | undefined>(snap.gate);

	$effect(() => {
		logs.length;
		if (logEl) logEl.scrollTop = logEl.scrollHeight;
	});
	$effect(() => {
		draft.text;
		if (draftEl) draftEl.scrollTop = draftEl.scrollHeight;
	});

	const TIME_LABEL: Record<string, string> = { same: '직전과 같은 때', later: '직전보다 뒤', earlier: '회상' };
	const statusLabel = (r: RunRecord) =>
		r.status === 'waiting'
			? `대기 (${r.gate?.kind})`
			: r.status === 'stopped'
				? `정지: ${STOP_LABEL[r.stopReason ?? ''] ?? r.stopReason}`
				: r.status === 'done'
					? '끝'
					: '실행 중';
</script>

{#if gate && !snap.running}
	<section class="gate">
		<h3>게이트: {gate.label}</h3>
		{#if gate.kind === 'contract' && gate.contract}
			{@const c = gate.contract}
			<p><b>{c.chapter} {c.index}번째 장면</b>{c.closesChapter ? ' · 챕터를 닫음' : ''}</p>
			<p>{c.gist}</p>
			<p class="muted">출연: {c.cast.join(', ')} · 시점: {c.pov}{c.location ? ` · 장소: ${c.location}` : ''}{c.mentions.length ? ` · 언급: ${c.mentions.join(', ')}` : ''}{c.introduces.length ? ` · 새 인물: ${c.introduces.join(', ')}` : ''}</p>
			{#if c.time || c.threads?.length}<p class="muted">{c.time ? `시간: ${TIME_LABEL[c.time.relation] ?? c.time.relation}${c.time.label ? ` (${c.time.label})` : ''}` : ''}{c.threads?.length ? ` · 움직일 줄기: ${c.threads.join(' / ')}` : ''}</p>{/if}
			{#if c.rewriteOf}<p class="muted">작가가 쓴 장면을 같은 자리에서 다시 쓰는 계약입니다.</p>{/if}
			{#if c.covers?.length}<p class="muted">맡은 아웃라인 항목: {c.covers.join(' / ')}</p>{/if}
			<ul>
				{#each c.must as m (m.id)}<li>반드시 [{m.id}] {m.text}</li>{/each}
				{#each c.mustNot as m (m.id)}<li>금지 [{m.id}] {m.text}</li>{/each}
			</ul>
			{#if c.scenario?.length}
				<p class="muted">시나리오 (이 순서로 씁니다)</p>
				<ol>
					{#each c.scenario as st (st.id)}<li>{st.text}</li>{/each}
				</ol>
			{/if}
			<div class="row">
				<button class="primary" onclick={async () => { await onapprove('contract', c.id, 'approve'); onresume(gate.run, opts()); }}>승인하고 쓰기</button>
				<button onclick={async () => { await onapprove('contract', c.id, 'reject'); onresume(gate.run, opts()); }}>기각하고 다시 기획</button>
			</div>
		{:else if gate.kind === 'outline'}
			<p>아웃라인이 승인되지 않았거나 승인 뒤에 바뀌었습니다. 기획이 이 아웃라인을 읽습니다.{gate.outlineChanged ? ' (기다리는 동안 다시 바뀌었습니다. 지금 내용으로 승인합니다)' : ''}</p>
			<pre class="outline">{gate.outline}</pre>
			<p class="muted">고치려면 bible 탭의 아웃라인을 저장한 뒤 승인하세요.</p>
			{#if snap.outline.hash}
				<button class="primary" onclick={async () => { await onapprove('outline', snap.outline.hash!, 'approve'); onresume(gate.run, opts()); }}>아웃라인 승인하고 계속</button>
			{:else}
				<button class="primary" onclick={() => onresume(gate.run, opts())}>이어 가기 (아웃라인 비어 있음)</button>
			{/if}
		{:else if gate.kind === 'chapter'}
			<p>챕터가 닫혔습니다. 원고를 확인하고 필요하면 장면을 고치거나 리롤한 뒤 승인하세요.</p>
			<button class="primary" onclick={async () => { await onapprove('chapter', gate.target!, 'approve'); onresume(gate.run, opts()); }}>챕터 승인하고 계속</button>
		{:else}
			<p>검토 탭에서 {gate.kind === 'conflict' ? '설정 충돌' : '새 인물'} 항목을 결정한 뒤 이어 가세요.</p>
			<button class="primary" onclick={() => onresume(gate.run, opts())}>이어 가기</button>
		{/if}
	</section>
{/if}

<section>
	<div class="grid">
		<label>장면 수 <input type="number" min="0" max="50" bind:value={count} /></label>
		<label>호출 상한 <input type="number" min="1" max="1000" bind:value={maxCalls} /></label>
		<label>모델
			<select bind:value={backend}>
				<option value="">설정대로 ({snap.config.models.write.backend}/{snap.config.models.write.model})</option>
				<option value="mock">mock (LLM 없이)</option>
			</select>
		</label>
	</div>
	<textarea rows="2" placeholder="방향 메모 (선택). 기획에 그대로 들어갑니다" bind:value={direction}></textarea>
	<div class="row">
		{#if snap.running}
			<button class="danger" onclick={onstop}>멈추기</button>
			<span class="muted">실행 중…</span>
		{:else}
			<button class="primary" onclick={() => onstart(opts())}>{count === 0 ? '상태 갱신만' : `장면 ${count}개 쓰기`}</button>
			{#if resumable && !gate}
				<button onclick={() => onresume(resumable.id, opts())}>이어 가기 (남은 {resumable.remaining})</button>
			{/if}
		{/if}
	</div>
</section>

{#if draft.text}
	<section>
		<h3>{draft.label}</h3>
		<div class="draft" bind:this={draftEl}>{draft.text}</div>
	</section>
{/if}

<section>
	<h3>기록</h3>
	<pre class="log" bind:this={logEl}>{logs.join('\n')}</pre>
</section>

<section>
	<h3>최근 실행</h3>
	<table>
		<tbody>
			{#each snap.runs as r (r.id)}
				<tr title={r.stopDetail ?? ''}>
					<td>{r.id}</td>
					<td>{statusLabel(r)}</td>
					<td>장면 {r.scenes.length}/{r.requested}</td>
					<td>호출 {r.spent.calls}</td>
					<td>{Math.round(r.spent.ms / 1000)}초</td>
				</tr>
			{/each}
		</tbody>
	</table>
</section>

<style>
	section {
		margin-bottom: 16px;
	}
	h3 {
		font-size: 13px;
		margin: 0 0 6px;
	}
	.gate {
		border: 1px solid var(--accent);
		background: var(--accent-weak);
		border-radius: 8px;
		padding: 10px 12px;
	}
	.gate ul {
		padding-left: 18px;
		margin: 6px 0;
	}
	.gate p {
		margin: 4px 0;
	}
	.outline {
		white-space: pre-wrap;
		max-height: 220px;
		overflow: auto;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 8px;
		font-size: 12px;
		margin: 6px 0;
	}
	.grid {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		margin-bottom: 6px;
	}
	.grid input {
		width: 64px;
	}
	.grid select {
		max-width: 260px;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
		margin-top: 6px;
		flex-wrap: wrap;
	}
	.draft {
		font-family: var(--serif);
		white-space: pre-wrap;
		max-height: 260px;
		overflow: auto;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 8px;
	}
	.log {
		max-height: 300px;
		overflow: auto;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 8px;
		font-size: 12px;
		white-space: pre-wrap;
		margin: 0;
	}
	table {
		font-size: 12px;
		border-collapse: collapse;
		width: 100%;
	}
	td {
		border-top: 1px solid var(--line);
		padding: 3px 4px;
	}
</style>
