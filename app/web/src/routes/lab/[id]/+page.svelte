<script lang="ts">
	import { page } from '$app/state';
	import { api, type LabChoice, type LabCount, type LabNote, type LabSummary, type LabView } from '#lib/api.ts';

	const id = $derived(page.params.id ?? '');
	const base = $derived(`/lab/${encodeURIComponent(id)}`);
	let view = $state<LabView>();
	let error = $state('');
	let notice = $state('');
	let tab = $state<'vote' | 'summary' | 'variants'>('vote');
	let index = $state(0);
	// 지금 보는 쌍의 글마다 붙이는 표시(놓인 순서대로). 표를 던질 때 함께 보낸다
	let notes = $state<LabNote[]>([]);
	// 세 글 비교에서 고른 자리 (가장 나은 글, 가장 못한 글). 표를 던지기 전까지는 화면에만 있다
	let best = $state<number | null>(null);
	let worst = $state<number | null>(null);
	let notePair = '';
	let els = $state<(HTMLElement | undefined)[]>([]);
	let busy = $state(false);
	// 집계는 평가 화면의 응답에 없다. 남은 쌍이 있으면 물어본 뒤에 읽는다 (안마다 센 것을 보면 던진 표의 좌우를 알 수 있다)
	let summary = $state<LabSummary>();

	const pair = $derived(view?.pairs[index]);
	// 원작이 섞인 쌍은 글이 셋이다
	const trio = $derived((pair?.items.length ?? 0) > 2);
	const unvoted = $derived(view?.pairs.filter((p) => !p.vote).length ?? 0);
	const missing = $derived(view ? view.status.total - view.status.done : 0);
	// 아직 평가가 남은 쌍: 표를 안 던진 쌍과 아직 만들지 않은 쌍
	const pending = $derived(unvoted + missing);
	const tagLabel = $derived(new Map(view?.tags.map((t) => [t.key, t.label]) ?? []));

	const SEAT2 = ['왼쪽', '오른쪽'];
	const SEAT3 = ['첫째', '둘째', '셋째'];
	const seat = (n: number, i: number) => (n > 2 ? SEAT3 : SEAT2)[i] ?? `${i + 1}번째`;

	const copy = (n?: LabNote): LabNote => ({ tags: [...(n?.tags ?? [])], marks: [...(n?.marks ?? [])] });
	function syncNote() {
		const p = view?.pairs[index];
		if (!p || p.id === notePair) return;
		notePair = p.id;
		notes = p.items.map((_, i) => copy(p.vote?.notes[i]));
		best = p.vote?.best ?? null;
		worst = p.vote?.worst ?? null;
	}

	async function load() {
		try {
			view = await api.get<LabView>(base);
			if (index >= view.pairs.length) index = Math.max(0, view.pairs.length - 1);
			syncNote();
		} catch (e) {
			error = (e as Error).message;
		}
	}

	// 처음 열 때와 실험이 바뀔 때 읽고, 표를 안 던진 첫 쌍으로 간다
	$effect(() => {
		void id;
		view = undefined;
		summary = undefined;
		notePair = '';
		index = 0;
		load().then(() => {
			const i = view?.pairs.findIndex((p) => !p.vote) ?? -1;
			if (i > 0) go(i);
		});
	});

	// 글을 만드는 동안에는 주기적으로 다시 읽는다
	$effect(() => {
		if (!view?.status.running) return;
		const t = setTimeout(load, 1500);
		return () => clearTimeout(t);
	});

	async function loadSummary() {
		try {
			summary = await api.get<LabSummary>(`${base}/summary`);
		} catch (e) {
			error = (e as Error).message;
		}
	}
	function openSummary() {
		tab = 'summary';
		// 남은 쌍이 없으면 바로 읽는다. 이미 본 집계는 새로 고친다
		if (!pending || summary) loadSummary();
	}

	function go(i: number) {
		if (!view || i < 0 || i >= view.pairs.length) return;
		index = i;
		notice = '';
		syncNote();
	}

	async function generate() {
		if (!view) return;
		const calls = missing * 2;
		const real = view.model.backend !== 'mock';
		if (real && !confirm(`실제 모델(${view.model.backend} · ${view.model.model})을 적어도 ${calls}번 부릅니다. 응답이 잘리면 이어 쓰는 호출이 더 듭니다. 계속할까요?`)) return;
		error = '';
		try {
			await api.post(`${base}/generate`);
			await load();
		} catch (e) {
			error = (e as Error).message;
		}
	}
	async function stop() {
		try {
			await api.post(`${base}/stop`);
		} catch (e) {
			error = (e as Error).message;
		}
	}

	async function send(body: Record<string, unknown>) {
		if (!pair || busy) return;
		busy = true;
		error = '';
		try {
			await api.post(`${base}/vote`, { pair: pair.id, notes, ...body });
			const here = index;
			notePair = '';
			await load();
			// 다음의 표 안 던진 쌍으로 간다. 없으면 그 자리에 머문다
			const pairs = view?.pairs ?? [];
			const next = pairs.findIndex((p, i) => i > here && !p.vote);
			const any = next >= 0 ? next : pairs.findIndex((p) => !p.vote);
			if (any >= 0) go(any);
			else notice = missing > 0 ? `만든 쌍에는 모두 표를 던졌습니다. 아직 만들지 않은 쌍이 ${missing}개 있습니다.` : '모든 쌍에 표를 던졌습니다. 집계 탭에서 결과를 볼 수 있습니다.';
		} catch (e) {
			error = (e as Error).message;
		}
		busy = false;
	}
	/** 두 글의 표 */
	const vote = (choice: LabChoice) => send({ choice });
	/** 세 글의 표. 가장 못한 글을 고르지 않으면 나머지 둘은 비슷하다는 뜻이다 */
	function voteTrio() {
		if (best === null) {
			notice = '가장 나은 글을 먼저 골라 주세요.';
			return;
		}
		send({ best, worst });
	}
	function pickBest(i: number) {
		best = best === i ? null : i;
		if (worst === best) worst = null;
		notice = '';
	}
	function pickWorst(i: number) {
		worst = worst === i ? null : i;
		if (best === worst) best = null;
	}

	function toggleTag(i: number, key: string) {
		const tags = notes[i]!.tags;
		notes[i]!.tags = tags.includes(key) ? tags.filter((t) => t !== key) : [...tags, key];
	}
	/** 글에서 끌어 고른 구절을 그 글의 거슬리는 구절로 적는다 */
	function mark(i: number) {
		const el = els[i];
		const sel = window.getSelection();
		const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? '';
		if (!el || !sel || !text || !sel.anchorNode || !sel.focusNode || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) {
			notice = `${seat(notes.length, i)} 글에서 구절을 먼저 끌어서 고르세요.`;
			return;
		}
		notice = '';
		const cut = text.slice(0, 200);
		if (!notes[i]!.marks.includes(cut)) notes[i]!.marks = [...notes[i]!.marks, cut];
		sel.removeAllRanges();
	}
	function unmark(i: number, m: string) {
		notes[i]!.marks = notes[i]!.marks.filter((x) => x !== m);
	}

	function onkey(e: KeyboardEvent) {
		if (tab !== 'vote' || !pair || e.ctrlKey || e.metaKey || e.altKey) return;
		const t = e.target as HTMLElement | null;
		// 글자를 넣는 칸에서만 비킨다. 문제 표시의 체크박스나 단추에 초점이 있어도 숫자 키는 표다
		if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox'))) return;
		if (e.key === 'ArrowLeft') return go(index - 1);
		if (e.key === 'ArrowRight') return go(index + 1);
		if (trio) {
			// 세 글: 1~3으로 가장 나은 글, q·w·e로 가장 못한 글을 고르고 Enter로 던진다
			const b = ['1', '2', '3'].indexOf(e.key);
			const w = ['q', 'w', 'e'].indexOf(e.key.toLowerCase());
			if (b >= 0) pickBest(b);
			else if (w >= 0) pickWorst(w);
			else if (e.key === 'Enter' && t?.tagName !== 'BUTTON') voteTrio();
			return;
		}
		const choice = ({ '1': 'left', '2': 'right', '3': 'same', '4': 'neither' } as Record<string, LabChoice>)[e.key];
		if (choice) vote(choice);
	}

	const paras = (s: string) => s.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
	const CHOICE: Record<LabChoice, string> = { left: '왼쪽이 낫다', right: '오른쪽이 낫다', same: '비슷하다', neither: '둘 다 나쁘다' };
	/** 던진 표를 한 줄로 */
	function voted(p: NonNullable<typeof pair>): string {
		const v = p.vote;
		if (!v) return '';
		if (v.choice) return CHOICE[v.choice];
		const n = p.items.length;
		const b = typeof v.best === 'number' ? seat(n, v.best) : '?';
		return typeof v.worst === 'number' ? `가장 나은 글 ${b}, 가장 못한 글 ${seat(n, v.worst)}` : `가장 나은 글 ${b}, 나머지 둘은 비슷하다`;
	}
	const rows = (s: LabSummary): [string, LabCount][] => [['전체', s.overall], ...Object.entries(s.byGenre)];
	const tagRows = (s: LabSummary) =>
		(view?.tags ?? [])
			.map((t) => ({ label: t.label, a: s.tags.a[t.key] ?? 0, b: s.tags.b[t.key] ?? 0, ref: s.tags.ref[t.key] ?? 0 }))
			.filter((r) => r.a || r.b || r.ref);
	/** 표시한 구절을 보여 줄 칸. 원작이 섞인 표가 있으면 원작 칸을 더한다 */
	const markCols = (s: LabSummary): ('a' | 'b' | 'ref')[] => (s.ref.trios ? ['a', 'b', 'ref'] : ['a', 'b']);
	const sources = $derived(view?.fixtures.filter((x) => x.source) ?? []);
</script>

<svelte:window onkeydown={onkey} />

<main>
	<p><a href="/lab">← 문체 실험</a></p>
	{#if error}<p class="err">{error}</p>{/if}
	{#if view}
		<h1>{view.title}</h1>
		<p class="muted">
			{view.a.name} 대 {view.b.name} · {view.model.backend === 'mock' ? 'mock' : `${view.model.backend} · ${view.model.model}`} ·
			{view.fixtures.map((x) => x.title).join(', ')} · 쌍 {view.status.done}/{view.status.total} · 표 {view.voted}
		</p>

		<div class="bar">
			{#if view.status.running}
				<span>글을 만드는 중입니다 ({view.status.done}/{view.status.total})</span>
				<button onclick={stop}>멈추기</button>
			{:else if missing > 0}
				<button class="primary" onclick={generate}>{view.status.done ? '남은 글 만들기' : '글 만들기'} (호출 {missing * 2}번)</button>
				<span class="muted small">
					{view.model.backend === 'mock' ? '가짜 응답으로 만듭니다.' : '실제 모델을 부릅니다. 응답이 잘리면 호출이 더 듭니다.'} 보여 주는 글은 검사와 수리를 거치지 않은 초안입니다.
				</span>
			{/if}
		</div>
		{#if view.status.error}
			<p class="err">만들다가 멈췄습니다: {view.status.error}</p>
			<p class="muted small">오류가 나면 다시 부르지 않고 멈춥니다. 원인을 확인한 뒤 '남은 글 만들기'로 이어서 만듭니다.</p>
		{/if}

		<nav>
			<button class:on={tab === 'vote'} onclick={() => (tab = 'vote')}>평가{unvoted ? ` (남은 쌍 ${unvoted})` : ''}</button>
			<button class:on={tab === 'summary'} onclick={openSummary}>집계</button>
			<button class:on={tab === 'variants'} onclick={() => (tab = 'variants')}>두 안</button>
		</nav>

		{#if tab === 'vote'}
			{#if !pair}
				<p class="muted">아직 만든 글이 없습니다. 위의 '글 만들기'로 시작하세요.</p>
			{:else}
				<div class="pairhead">
					<button onclick={() => go(index - 1)} disabled={index === 0}>← 앞</button>
					<span>
						{index + 1} / {view.pairs.length} · {pair.label}{view.repeats > 1 ? ` · ${pair.round}번째` : ''}
					</span>
					<button onclick={() => go(index + 1)} disabled={index >= view.pairs.length - 1}>뒤 →</button>
					{#if pair.vote}<span class="voted">던진 표: {voted(pair)}</span>{/if}
				</div>
				<p class="muted small">
					{#if trio}
						같은 장면의 글 셋입니다. 둘은 두 안이 쓴 글이고 하나는 원작의 그 장면입니다. 어느 것이 무엇인지는 무작위로 섞여 있습니다.
					{:else}
						같은 장면을 두 안으로 쓴 글입니다. 어느 쪽이 어느 안인지는 쌍마다 무작위로 섞여 있습니다.
					{/if}
				</p>
				{#if notice}<p class="notice">{notice}</p>{/if}

				<div class={trio ? 'three' : 'two'}>
					{#each pair.items as s, i (i)}
						<section class:best={trio && best === i} class:worst={trio && worst === i}>
							<h2>
								{seat(pair.items.length, i)}
								<span class="muted small">{s.text.length}자{s.complete ? '' : ' · 응답이 잘린 글'}</span>
							</h2>
							{#if trio}
								<div class="rank">
									<button class:on={best === i} onmousedown={(e) => e.preventDefault()} onclick={() => pickBest(i)}>가장 낫다 <span class="key">{i + 1}</span></button>
									<button class:on={worst === i} onmousedown={(e) => e.preventDefault()} onclick={() => pickWorst(i)}>가장 못하다 <span class="key">{'qwe'[i]}</span></button>
								</div>
							{/if}
							<div class="prose" bind:this={els[i]}>
								{#each paras(s.text) as p, k (k)}<p>{p}</p>{/each}
							</div>
							{#if notes[i]}
								<div class="marks">
									<button onmousedown={(e) => e.preventDefault()} onclick={() => mark(i)}>고른 구절을 거슬리는 곳으로 표시</button>
									{#each notes[i].marks as m (m)}
										<span class="chip">“{m}” <button class="x" title="표시 지우기" onclick={() => unmark(i, m)}>×</button></span>
									{/each}
								</div>
								<details open={notes[i].tags.length > 0}>
									<summary>이 글의 문제 ({notes[i].tags.length})</summary>
									{#each view.tags as t (t.key)}
										<label><input type="checkbox" checked={notes[i].tags.includes(t.key)} onchange={() => toggleTag(i, t.key)} /> {t.label}</label>
									{/each}
								</details>
							{/if}
						</section>
					{/each}
				</div>

				{#if trio}
					<div class="choices">
						<button class="primary" disabled={busy || best === null} onclick={voteTrio}>표 던지기 <span class="key">Enter</span></button>
						<span class="muted small">
							{#if best === null}
								가장 나은 글을 골라 주세요.
							{:else if worst === null}
								가장 나은 글: {seat(3, best)}. 가장 못한 글을 고르지 않으면 나머지 둘은 비슷하다는 뜻으로 적습니다.
							{:else}
								가장 나은 글: {seat(3, best)}, 가장 못한 글: {seat(3, worst)}.
							{/if}
						</span>
					</div>
					<p class="muted small">
						숫자 키 1~3으로 가장 나은 글, q·w·e로 가장 못한 글을 고르고 Enter로 던집니다. ← →로 쌍을 옮깁니다. 표시한 문제와 구절은 표와 함께 저장됩니다. 표는 다시 던질 수 있습니다.
					</p>
				{:else}
					<div class="choices">
						{#each ['left', 'right', 'same', 'neither'] as const as c, i (c)}
							<button class:primary={c === 'left' || c === 'right'} class:picked={pair.vote?.choice === c} disabled={busy} onclick={() => vote(c)}>
								{CHOICE[c]} <span class="key">{i + 1}</span>
							</button>
						{/each}
					</div>
					<p class="muted small">숫자 키 1~4로 표를 던지고, ← →로 쌍을 옮깁니다. 표시한 문제와 구절은 표와 함께 저장됩니다. 표는 다시 던질 수 있습니다.</p>
				{/if}
			{/if}
		{:else if tab === 'summary'}
			{#if !summary}
				{#if pending}
					<p class="notice">
						아직 표를 안 던졌거나 만들지 않은 쌍이 {pending}개 있습니다. 집계에는 안마다 받은 표와 표시한 구절이 나와서, 지금 보면 이미 본 쌍에서 어느 쪽이 어느 안이었는지 알게 됩니다. 남은
						평가가 한쪽으로 기울 수 있습니다.
					</p>
					<button onclick={loadSummary}>그래도 지금 보기</button>
				{:else}
					<p class="muted">집계를 읽는 중입니다.</p>
				{/if}
			{:else}
			{@const s = summary}
			<p class="muted small">쌍 {s.pairs}개 가운데 표 {s.voted}개, 그중 승패가 갈린 표 {s.decisive}개입니다.</p>
			<p class={s.verdict.winner ? 'verdict win' : 'verdict'}>
				{s.verdict.note}
				{#if s.verdict.winner}앞선 안: <b>{s.verdict.winner === 'a' ? view.a.name : view.b.name}</b>{/if}
			</p>
			<table>
				<thead>
					<tr><th></th><th>A · {view.a.name}</th><th>B · {view.b.name}</th><th>비슷하다</th><th>둘 다 나쁘다</th></tr>
				</thead>
				<tbody>
					{#each rows(s) as [label, c] (label)}
						<tr><th>{label}</th><td>{c.a}</td><td>{c.b}</td><td>{c.same}</td><td>{c.neither}</td></tr>
					{/each}
				</tbody>
			</table>

			<h2>표시한 문제</h2>
			{#if tagRows(s).length}
				<table>
					<thead>
						<tr><th></th><th>A · {view.a.name}</th><th>B · {view.b.name}</th>{#if s.ref.trios}<th>원작</th>{/if}</tr>
					</thead>
					<tbody>
						{#each tagRows(s) as r (r.label)}
							<tr><th>{r.label}</th><td>{r.a}</td><td>{r.b}</td>{#if s.ref.trios}<td>{r.ref}</td>{/if}</tr>
						{/each}
					</tbody>
				</table>
				{#if s.ref.trios}
					<p class="muted small">원작에는 붙지 않고 두 안의 글에만 붙는 문제가 기본 지시를 고칠 자리입니다. 두 안의 글은 원작이 없는 쌍에서도 표시를 받으므로 수를 그대로 견주지는 마세요.</p>
				{/if}
			{:else}
				<p class="muted">표시한 문제가 없습니다.</p>
			{/if}

			{#if s.ref.trios}
				<h2>원작과 견주기</h2>
				<p class="muted small">
					원작이 섞인 세 글 비교에 던진 표 {s.ref.trios}개 가운데, 그 원작 장면을 처음 본 표 {s.ref.counted}개만 셉니다.
					{#if s.ref.seen}다른 실험에서 이미 본 원작이라 뺀 표가 {s.ref.seen}개 있습니다.{/if}
					표가 적어서 비율로 읽기는 어렵습니다.
				</p>
				<table>
					<thead>
						<tr><th></th><th>원작보다 낫다</th><th>원작보다 못하다</th><th>비슷하다</th></tr>
					</thead>
					<tbody>
						<tr><th>A · {view.a.name}</th><td>{s.ref.vs.a.win}</td><td>{s.ref.vs.a.lose}</td><td>{s.ref.vs.a.same}</td></tr>
						<tr><th>B · {view.b.name}</th><td>{s.ref.vs.b.win}</td><td>{s.ref.vs.b.lose}</td><td>{s.ref.vs.b.same}</td></tr>
					</tbody>
				</table>
				<p class="muted small">원작이 가장 나은 글로 뽑힌 것이 {s.ref.best}번, 가장 못한 글로 뽑힌 것이 {s.ref.worst}번입니다.</p>
				{#if s.ref.shared.length}
					<p class="notice">원작과 길게 겹치는 구절이 있는 글이 있습니다. 모델이 원작을 외워 쓴 것일 수 있으니 그 쌍의 표는 가려서 보세요.</p>
					<ul>
						{#each s.ref.shared as x (x.label)}<li>{x.label}: A {x.a}자, B {x.b}자</li>{/each}
					</ul>
				{/if}
			{/if}

			<h2>거슬린다고 표시한 구절</h2>
			<div class={s.ref.trios ? 'three' : 'two'}>
				{#each markCols(s) as v (v)}
					<section>
						<h3>{v === 'ref' ? '원작' : `${v.toUpperCase()} · ${view[v].name}`}</h3>
						{#if s.marks[v].length}
							<ul>
								{#each s.marks[v] as m (m.text)}<li>“{m.text}”{m.n > 1 ? ` (${m.n}번)` : ''}</li>{/each}
							</ul>
						{:else}
							<p class="muted">없습니다.</p>
						{/if}
					</section>
				{/each}
			</div>
			<p class="muted small">
				이 결과는 기본값에 자동으로 반영되지 않습니다. 옮길 만하다고 보면 기본 집필 원칙(runtime/src/core/style/rules-prose.ts)을 직접 고칩니다. 표시한 문제는
				{[...tagLabel.values()].length}가지 규칙 이름에 맞춰 두어, 어느 검사나 지침을 손볼지 가리킵니다.
			</p>
			{#if sources.length}
				<p class="muted small">
					원작 출처:
					{#each sources as x, i (x.id)}{i ? ', ' : ''}{x.source?.author} 「{x.source?.work}」({x.source?.year}, 위키문헌 전사본){/each}. 저작권 보호기간이 끝난 글입니다.
				</p>
			{/if}
			{/if}
		{:else}
			<h2>두 안에서 다른 줄</h2>
			<div class="two">
				<section>
					<h3>A · {view.a.name}에만 있는 줄</h3>
					{#if view.diff.onlyA.length}
						<ul>
							{#each view.diff.onlyA as l (l)}<li>{l}</li>{/each}
						</ul>
					{:else}<p class="muted">없습니다.</p>{/if}
				</section>
				<section>
					<h3>B · {view.b.name}에만 있는 줄</h3>
					{#if view.diff.onlyB.length}
						<ul>
							{#each view.diff.onlyB as l (l)}<li>{l}</li>{/each}
						</ul>
					{:else}<p class="muted">없습니다.</p>{/if}
				</section>
			</div>
			<h2>전문</h2>
			<div class="two">
				<section>
					<h3>A · {view.a.name}</h3>
					<pre>{view.a.rules}</pre>
				</section>
				<section>
					<h3>B · {view.b.name}</h3>
					<pre>{view.b.rules}</pre>
				</section>
			</div>
		{/if}
	{/if}
</main>

<style>
	main {
		max-width: 1180px;
		margin: 24px auto;
		padding: 0 16px 48px;
	}
	h1 {
		font-size: 20px;
		margin: 4px 0;
	}
	h2 {
		font-size: 14px;
		margin: 16px 0 6px;
	}
	h3 {
		font-size: 13px;
		margin: 0 0 4px;
	}
	.bar {
		display: flex;
		gap: 10px;
		align-items: center;
		flex-wrap: wrap;
		min-height: 30px;
	}
	nav {
		display: flex;
		gap: 4px;
		margin: 14px 0 10px;
		border-bottom: 1px solid var(--line);
	}
	nav button {
		border: none;
		border-bottom: 2px solid transparent;
		border-radius: 0;
		background: none;
		padding: 6px 12px;
	}
	nav button.on {
		border-bottom-color: var(--accent);
		color: var(--accent);
	}
	.pairhead {
		display: flex;
		gap: 10px;
		align-items: center;
		flex-wrap: wrap;
	}
	.voted {
		color: var(--ok);
		font-size: 12px;
	}
	.two {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 16px;
	}
	.three {
		display: grid;
		grid-template-columns: 1fr 1fr 1fr;
		gap: 14px;
	}
	.three .prose {
		font-size: 14px;
		padding: 4px 12px;
	}
	.rank {
		display: flex;
		gap: 6px;
		margin-bottom: 6px;
	}
	.rank button.on {
		background: var(--accent);
		border-color: var(--accent);
		color: var(--panel);
	}
	section.best .prose {
		border-color: var(--ok);
	}
	section.worst .prose {
		border-color: var(--hard);
	}
	section {
		min-width: 0;
	}
	section h2 {
		margin-top: 8px;
	}
	.prose {
		font-family: var(--serif);
		font-size: 15px;
		line-height: 1.85;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 6px 16px;
	}
	.prose p {
		margin: 10px 0;
		white-space: pre-wrap;
	}
	.marks {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		align-items: center;
		margin: 8px 0 4px;
		font-size: 12px;
	}
	.chip {
		background: var(--hard-weak);
		border-radius: 4px;
		padding: 1px 2px 1px 6px;
	}
	.x {
		border: none;
		background: none;
		padding: 0 4px;
	}
	details {
		font-size: 13px;
	}
	details label {
		display: block;
		margin: 2px 0;
	}
	.choices {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
		margin-top: 16px;
		position: sticky;
		bottom: 0;
		background: var(--bg);
		padding: 10px 0;
		border-top: 1px solid var(--line);
	}
	.choices button {
		padding: 8px 16px;
	}
	.choices button.picked {
		outline: 2px solid var(--ok);
		outline-offset: 1px;
	}
	.key {
		opacity: 0.6;
		font-size: 11px;
		margin-left: 4px;
	}
	.notice {
		color: var(--soft);
		margin: 6px 0;
	}
	.verdict {
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 8px 12px;
		background: var(--panel);
	}
	.verdict.win {
		border-color: var(--ok);
	}
	table {
		border-collapse: collapse;
		margin: 8px 0;
	}
	th,
	td {
		border: 1px solid var(--line);
		padding: 4px 12px;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	th:first-child {
		text-align: left;
	}
	pre {
		white-space: pre-wrap;
		font: inherit;
		font-size: 12.5px;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 8px 12px;
		margin: 0;
	}
	.small {
		font-size: 12px;
	}
	@media (max-width: 900px) {
		.three {
			grid-template-columns: 1fr;
		}
	}
	@media (max-width: 760px) {
		.two {
			grid-template-columns: 1fr;
		}
	}
</style>
