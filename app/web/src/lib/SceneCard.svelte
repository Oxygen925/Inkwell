<script lang="ts">
	import type { Scene } from './api';

	let {
		scene,
		index,
		busy,
		isHead,
		showTags,
		onedit,
		onreroll,
		onrewind,
		onchoose,
		onclear,
		onreextract
	}: {
		scene: Scene;
		index: number;
		busy: boolean;
		isHead: boolean;
		showTags: boolean;
		onedit: (body: string) => Promise<void>;
		onreroll: () => void;
		onrewind: () => void;
		onchoose: (id: string) => void;
		onclear: (finding: string) => void;
		onreextract: () => void;
	} = $props();

	let editing = $state(false);
	let draft = $state('');
	let showSummary = $state(false);

	const byLabel = { model: '모델', user: '사용자', author: '작가' } as const;

	function startEdit() {
		draft = scene.body;
		editing = true;
	}
	async function save() {
		await onedit(draft);
		editing = false;
	}
	/** 인용을 본문에서 강조한다 */
	function marked(body: string): { text: string; hit: boolean }[] {
		const quotes = scene.flagged.map((f) => f.quote).filter((q): q is string => !!q && body.includes(q));
		if (!quotes.length) return [{ text: body, hit: false }];
		const out: { text: string; hit: boolean }[] = [];
		let rest = body;
		while (rest) {
			let best = -1;
			let q = '';
			for (const x of quotes) {
				const i = rest.indexOf(x);
				if (i >= 0 && (best < 0 || i < best)) {
					best = i;
					q = x;
				}
			}
			if (best < 0) {
				out.push({ text: rest, hit: false });
				break;
			}
			if (best) out.push({ text: rest.slice(0, best), hit: false });
			out.push({ text: q, hit: true });
			rest = rest.slice(best + q.length);
		}
		return out;
	}
</script>

<article class:head={isHead}>
	<header>
		<span class="no">장면 {index + 1}</span>
		<span class="badge">{byLabel[scene.by]}</span>
		{#if scene.revised}<span class="badge">{scene.via === 'external' ? '외부 편집' : '수정됨'}</span>{/if}
		{#if !scene.extracted}<span class="badge warn" title="다음 실행이나 '상태 갱신'에서 추출합니다">상태 미반영</span>{/if}
		{#if scene.reextractPending}<span class="badge warn" title="다음 실행의 따라잡기에서 다시 추출합니다">다시 추출 대기</span>{/if}
		{#if scene.moment}<span class="badge" title="이야기 시점">{scene.moment}</span>{/if}
		{#if scene.contract}<span class="gist" title={scene.contract.gist}>{scene.contract.gist}</span>{/if}
		<span class="spacer"></span>
		{#if scene.siblings.length > 1}
			<select
				disabled={busy}
				value={scene.id}
				onchange={(e) => onchoose((e.target as HTMLSelectElement).value)}
				title="리롤한 다른 버전"
			>
				{#each scene.siblings as s, i (s.id)}
					<option value={s.id}>버전 {i + 1}/{scene.siblings.length} · {s.preview.slice(0, 16)}…</option>
				{/each}
			</select>
		{/if}
		<button disabled={busy} onclick={startEdit}>고치기</button>
		<button disabled={busy} onclick={onreroll} title={scene.contract ? '같은 계약으로 이 장면을 다시 씁니다' : '이 장면에서 계약을 뽑아 같은 자리를 다시 씁니다'}>리롤</button>
		{#if !isHead}<button disabled={busy} onclick={onrewind} title="현재 위치를 이 장면으로 옮깁니다. 뒤 장면은 가지로 남습니다">여기로 되감기</button>{/if}
		<button disabled={busy || scene.reextractPending} onclick={onreextract} title="이 장면의 상태를 다시 뽑습니다. 같은 연산의 검토 결정은 유지됩니다">다시 추출</button>
	</header>
	{#if scene.planCheck?.length}
		<p class="check" title="계약과 추출이 어긋났습니다 (기록만)">계약 대조: {scene.planCheck.join(' · ')}</p>
	{/if}

	{#if editing}
		<textarea rows="16" bind:value={draft}></textarea>
		<div class="row">
			<button class="primary" onclick={save}>저장 (새 revision)</button>
			<button onclick={() => (editing = false)}>취소</button>
			<span class="muted">뒤 장면은 같은 본문으로 다시 붙고 상태를 가져옵니다.</span>
		</div>
	{:else}
		<div class="body">
			{#if showTags}{scene.tagged}{:else}{#each marked(scene.body) as part, i (i)}{#if part.hit}<mark>{part.text}</mark>{:else}{part.text}{/if}{/each}{/if}
		</div>
	{/if}

	{#if scene.flagged.length}
		<ul class="flags">
			{#each scene.flagged as f (f.id)}
				<li>
					<b>{f.rule}</b> {f.message}{#if f.quote} — “{f.quote}”{/if}
					<button class="small" onclick={() => onclear(f.id)}>기각</button>
				</li>
			{/each}
		</ul>
	{/if}

	{#if scene.summary || scene.chapterSummary}
		<button class="link" onclick={() => (showSummary = !showSummary)}>{showSummary ? '요약 접기' : '요약 보기'}</button>
		{#if showSummary}
			{#if scene.summary}<p class="sum">{scene.summary}</p>{/if}
			{#if scene.chapterSummary}<p class="sum"><b>챕터 요약</b>{#if scene.chapterStale} <span class="muted">(고친 장면이 반영되기 전의 요약. 다음 실행에서 다시 만듭니다)</span>{/if} {scene.chapterSummary}</p>{/if}
		{/if}
	{/if}
</article>

<style>
	article {
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 12px 16px;
		margin-bottom: 12px;
	}
	article.head {
		border-color: var(--accent);
	}
	header {
		display: flex;
		gap: 6px;
		align-items: center;
		flex-wrap: wrap;
		margin-bottom: 8px;
		font-size: 12px;
	}
	.no {
		font-weight: 600;
	}
	.badge {
		background: var(--accent-weak);
		border-radius: 4px;
		padding: 0 6px;
	}
	.badge.warn {
		background: var(--hard-weak);
		color: var(--hard);
	}
	.gist {
		color: var(--muted);
		max-width: 360px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.spacer {
		flex: 1;
	}
	header button,
	header select {
		font-size: 12px;
		padding: 2px 8px;
	}
	.body {
		font-family: var(--serif);
		font-size: 16px;
		line-height: 1.85;
		white-space: pre-wrap;
		word-break: keep-all;
	}
	mark {
		background: var(--hard-weak);
		color: inherit;
		border-bottom: 2px solid var(--hard);
	}
	.flags {
		margin: 10px 0 0;
		padding: 8px 12px 8px 24px;
		background: var(--hard-weak);
		border-radius: 6px;
		font-size: 13px;
	}
	.flags b {
		color: var(--hard);
	}
	.small {
		font-size: 11px;
		padding: 0 6px;
		margin-left: 6px;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
		margin-top: 6px;
		flex-wrap: wrap;
	}
	.link {
		border: none;
		background: none;
		color: var(--accent);
		padding: 0;
		margin-top: 8px;
		font-size: 12px;
	}
	.check {
		font-size: 12px;
		color: var(--soft);
		margin: 4px 0;
	}
	.sum {
		font-size: 13px;
		color: var(--muted);
		margin: 6px 0 0;
	}
</style>
