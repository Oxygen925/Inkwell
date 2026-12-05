<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api, ApiError, PART_LABEL, w, type DraftStageView, type DraftView, type SetupEvent, type StageId, type StageValues, type Snapshot, type WorkConfig } from '#lib/api.ts';
	import StageEditor from '#lib/draft/StageEditor.svelte';
	import SettingsPanel from '#lib/SettingsPanel.svelte';

	// 작품 초안 만들기 (8부 7절). 왼쪽 단계 목록, 가운데 단계 내용, 오른쪽 점검 결과
	const id = $derived(page.params.id ?? '');
	let view = $state<DraftView>();
	let missing = $state(false);
	let overview = $state(false);
	let autoNote = $state('');
	let selected = $state<StageId>('premise');
	let edit = $state<StageValues[StageId]>();
	let base = $state('');
	let error = $state('');
	let notice = $state('');
	let problems = $state<string[]>([]);
	let direction = $state('');
	// 작업마다 받는 글 (사용자 결정 2026-11-18: 여러 작업이 함께 돈다)
	let streams = $state<Record<string, { stage: string; text: string; chat: boolean }>>({});
	// 단계 대화 (사용자 결정 2026-11-18: 승인 전에 AI와 말만 주고받는다)
	let chatText = $state('');
	// 골라 다시 뽑기 (사용자 결정 2026-11-18): 살릴 항목의 키. 단계를 옮기거나 새로 만들면 비운다
	let keep = $state<string[]>([]);
	// 부분마다 다시 뽑을 수 있는 칸 (runtime/src/modules/plot/draft-flow.ts의 ITEM_FIELDS와 같다)
	const ITEM_FIELDS: Record<string, string[]> = {
		'questions.main': ['picks'],
		'world.main': ['places', 'rules'],
		'characters.main': ['pov', 'characters', 'picks'],
		'relations.main': ['relations', 'secrets', 'address', 'picks'],
		'plot.beats': ['beats', 'picks'],
		'plot.chapters': ['chapters'],
		'style.examples': ['examples', 'principles']
	};
	const partOf = (stage: StageId, key: string) => {
		const field = key.split(':')[0]!;
		return view?.stages.find((s) => s.id === stage)?.parts.find((p) => ITEM_FIELDS[`${stage}.${p.name}`]?.includes(field))?.name;
	};
	const keptIn = (part: string) => keep.filter((k) => partOf(selected, k) === part);
	// 보낸 뒤 답을 기다리는 말 (단계마다)
	let pending = $state<Record<string, string>>({});
	let connected = $state(false);
	// 초안 중에는 작품 화면으로 갈 수 없어 모델 설정을 여기서 연다
	let settings = $state<WorkConfig>();
	async function openSettings() {
		settings = settings ? undefined : (await api.get<Snapshot>(w(id))).config;
	}

	const STATUS_LABEL = { empty: '없음', generated: '만듦', approved: '승인', stale: '참고가 바뀜' } as const;
	const cur = $derived(view?.stages.find((s) => s.id === selected));
	const dirty = $derived(edit !== undefined && JSON.stringify($state.snapshot(edit)) !== base);
	const jobs = $derived(view?.jobs ?? []);
	const autoRunning = $derived(jobs.some((j) => j.kind === 'auto'));
	/** 만들기·다시 뽑기가 도는 단계 (그 단계는 고치기를 막는다) */
	const making = (stage: string) => autoRunning || jobs.some((j) => j.stage === stage && j.kind !== 'chat');
	const makingAny = $derived(jobs.some((j) => j.kind !== 'chat'));
	const curMaking = $derived(making(selected));
	/** 통째로 만드는 중이면 그 단계의 항목 도구도 막는다 */
	const curWhole = $derived(autoRunning || jobs.some((j) => j.stage === selected && j.kind === 'generate'));
	/** 다시 만드는 중인 항목 */
	const busyKeys = $derived(jobs.filter((j) => j.stage === selected && j.kind === 'redo').flatMap((j) => j.keys ?? []));
	const chatBusy = $derived(jobs.some((j) => j.stage === selected && j.kind === 'chat'));
	const label = (stage: string) => view?.stages.find((s) => s.id === stage)?.label ?? stage;
	const labelOf = (s?: string) => view?.stages.find((x) => x.id === s)?.label ?? s ?? '';
	const allApproved = $derived(!!view && view.stages.every((s) => s.status === 'approved'));
	const allGenerated = $derived(!!view && view.stages.every((s) => s.status !== 'empty'));
	const stageVal = <K extends StageId>(k: K) => view?.stages.find((s) => s.id === k)?.value as StageValues[K] | undefined;
	// 인물 단계의 이름 (관계·예시에서 고를 때 쓴다). 지금 고치는 값이 인물 단계면 그것을 쓴다
	const names = $derived.by(() => {
		const v = (selected === 'characters' ? edit : view?.stages.find((s) => s.id === 'characters')?.value) as StageValues['characters'] | undefined;
		return v?.characters.map((c) => c.name).filter(Boolean) ?? [];
	});

	function resetEdit(s: DraftStageView | undefined) {
		// view는 $state라 값이 프록시다. structuredClone 대신 snapshot을 쓴다
		const v = s?.value === undefined ? undefined : $state.snapshot(s.value);
		edit = v as StageValues[StageId] | undefined;
		base = v === undefined ? '' : JSON.stringify(v);
	}

	async function refresh(keepEdit = false) {
		try {
			const v = await api.get<DraftView>(`${w(id)}/draft`);
			if (v.finalized) {
				goto(`/w/${encodeURIComponent(id)}`);
				return;
			}
			view = v;
			if (!keepEdit || !dirty) resetEdit(v.stages.find((s) => s.id === selected));
		} catch (e) {
			if (e instanceof ApiError && /초안이 없습니다/.test(e.message)) missing = true;
			else error = (e as Error).message;
		}
	}

	function select(s: StageId) {
		if (dirty && !confirm('고친 내용을 저장하지 않았습니다. 버리고 옮길까요?')) return;
		overview = false;
		selected = s;
		direction = '';
		keep = [];
		problems = [];
		resetEdit(view?.stages.find((x) => x.id === s));
	}

	function openOverview() {
		if (dirty && !confirm('고친 내용을 저장하지 않았습니다. 버리고 요약으로 옮길까요?')) return;
		overview = true;
	}

	$effect(() => {
		const wid = id;
		refresh().then(() => {
			if (view?.stages.every((s) => s.status !== 'empty')) {
				overview = true;
				return;
			}
			const first = view?.stages.find((s) => s.status !== 'approved');
			if (first) {
				selected = first.id;
				resetEdit(first);
			}
		});
		const es = new EventSource(`/api${w(wid)}/events`);
		es.onopen = () => (connected = true);
		es.onerror = () => (connected = false);
		es.onmessage = (m) => {
			const e = JSON.parse(m.data) as SetupEvent | { type: string };
			if (e.type === 'setup.delta') {
				const d = e as Extract<SetupEvent, { type: 'setup.delta' }>;
				const key = d.job ?? d.stage;
				const cur = streams[key] ?? (streams[key] = { stage: d.stage, text: '', chat: d.kind === 'chat' });
				cur.text += d.text;
			} else if (e.type === 'setup.failed') {
				const f = e as Extract<SetupEvent, { type: 'setup.failed' }>;
				delete pending[f.stage];
				autoNote = '';
				error = `'${label(f.stage)}' 실패: ${f.error}`;
				refresh(true);
			} else if (e.type === 'setup.changed') {
				const c = e as Extract<SetupEvent, { type: 'setup.changed' }>;
				// 생성 결과가 들어오면 그 단계의 편집을 새 값으로 바꾼다
				const generated = c.why === 'generated' || c.why === 'auto-done';
				if (c.why === 'auto-step' && c.note) autoNote = c.note;
				if (c.why === 'auto-done') {
					autoNote = '';
					overview = true;
				}
				if (c.why === 'generated' && c.stage === selected) {
					// 통째로 다시 만들었으면 살리기 표시를 비우고, 항목을 다시 만들었으면 그 항목만 뺀다
					const j = jobs.find((x) => x.job === c.job);
					keep = j?.kind === 'redo' ? keep.filter((k) => !j.keys?.includes(k)) : [];
				}
				if (c.note) notice = `'${label(c.stage)}': ${c.note}`;
				if (c.why === 'chat') delete pending[c.stage];
				if (c.why === 'ended' && c.job) {
					delete streams[c.job];
					delete pending[c.stage];
					autoNote = '';
				}
				refresh(!(generated && c.stage === selected));
			}
		};
		return () => es.close();
	});

	async function act(fn: () => Promise<unknown>, okMsg = '') {
		error = '';
		notice = '';
		try {
			await fn();
			if (okMsg) notice = okMsg;
		} catch (e) {
			error = (e as Error).message;
		}
	}

	async function save() {
		const v = await api.put<DraftView>(`${w(id)}/draft/stages/${selected}`, { value: $state.snapshot(edit) });
		view = v;
		resetEdit(v.stages.find((s) => s.id === selected));
	}

	const generate = (part?: string, useChat = false, only?: string[]) =>
		act(async () => {
			const name = part ?? cur?.parts[0]?.name ?? 'main';
			const partial = !!only?.length || keptIn(name).length > 0;
			if (dirty) {
				// 골라 다시 뽑기는 저장한 값을 기준으로 하므로 고친 것을 먼저 저장한다. 통째로 다시 뽑기는 버릴지 묻는다
				if (partial) await save();
				else if (!confirm('고친 내용을 저장하지 않았습니다. 버리고 다시 만들까요? (지금 값은 이전 결과로 보관됩니다)')) return;
			}
			// 저장한 값에 없는 항목(지운 것)의 살리기 표시는 뺀다
			const saved = (cur?.value ?? {}) as Record<string, unknown>;
			const exists = (k: string) => {
				const [field, idx] = k.split(':');
				const v = saved[field!];
				return idx === undefined ? v !== undefined : Array.isArray(v) && Number(idx) < v.length;
			};
			keep = keep.filter(exists);
			const kept = only ? undefined : keptIn(name);
			await api.post(`${w(id)}/draft/stages/${selected}/generate`, {
				part,
				direction: direction.trim() || undefined,
				useChat: useChat || undefined,
				keep: kept?.length ? kept : undefined,
				only
			});
			await refresh(true);
		});

	/** 저장하지 않고 고치는 중인 값도 AI가 보게 보낸다 */
	const sendChat = () =>
		act(async () => {
			const message = chatText.trim();
			if (!message) return;
			const stage = selected;
			pending[stage] = message;
			chatText = '';
			try {
				await api.post(`${w(id)}/draft/stages/${stage}/chat`, { message, value: dirty ? $state.snapshot(edit) : undefined });
			} catch (e) {
				delete pending[stage];
				chatText = message;
				throw e;
			}
			await refresh(true);
		});
	const clearChat = () =>
		act(async () => {
			if (!confirm('이 단계의 대화를 지울까요?')) return;
			view = await api.post<DraftView>(`${w(id)}/draft/stages/${selected}/chat/clear`);
		});

	/** 항목 하나만 다시 만든다 */
	const redoOne = (key: string) => {
		const part = partOf(selected, key);
		if (part) generate(cur && cur.parts.length > 1 ? part : undefined, false, [key]);
	};

	const stopJob = (job: string) => act(() => api.post(`${w(id)}/draft/jobs/${job}/stop`));
	const jobLabel = (j: (typeof jobs)[number]) =>
		j.kind === 'auto'
			? '전체 자동 생성'
			: j.kind === 'chat'
				? '대화'
				: j.kind === 'redo'
					? `다시 만들기: ${(j.keys ?? []).join(', ')}`
					: `${j.part && PART_LABEL[j.part] ? PART_LABEL[j.part] + ' ' : ''}만들기`;

	const runAuto = () =>
		act(async () => {
			if (dirty) await save();
			if (allGenerated && !confirm('이미 생성된 초안을 전제부터 끝까지 새로 자동 생성할까요? (이전 결과는 기록에 남습니다)')) return;
			autoNote = '전체 자동 생성 시작…';
			await api.post(`${w(id)}/draft/auto`, { direction: direction.trim() || undefined });
			await refresh(true);
		});

	const approve = () =>
		act(async () => {
			if (dirty) await save();
			view = await api.post<DraftView>(`${w(id)}/draft/stages/${selected}/approve`);
			resetEdit(view.stages.find((s) => s.id === selected));
			const next = view.stages.find((s) => s.status !== 'approved');
			if (next) select(next.id);
		}, '승인했습니다');

	const restore = (index: number) =>
		act(async () => {
			if (dirty && !confirm('고친 내용을 버리고 되돌릴까요?')) return;
			view = await api.post<DraftView>(`${w(id)}/draft/stages/${selected}/restore`, { index });
			resetEdit(view.stages.find((s) => s.id === selected));
		}, '이전 결과로 되돌렸습니다. 지금 값은 보관했습니다');

	/** 확정 (8부 7절). firstScene이면 이어서 기존 집필 실행으로 장면 1개를 쓴다. 호출 상한은 실행 탭의 기본값 (사용자 결정 2026-11-18) */
	const FIRST_SCENE_MAX_CALLS = 30;
	const finalize = (firstScene: boolean) =>
		act(async () => {
			problems = [];
			if (dirty) await save();
			const r = await api.post<{ ok: boolean; problems?: string[] }>(`${w(id)}/draft/finalize`, { autoApprove: true });
			if (!r.ok) {
				problems = r.problems ?? [];
				return;
			}
			if (firstScene) {
				try {
					await api.post(`${w(id)}/runs`, { count: 1, maxCalls: FIRST_SCENE_MAX_CALLS });
				} catch (e) {
					alert(`확정은 했지만 첫 장면을 시작하지 못했습니다: ${(e as Error).message}\n작품 화면의 실행 탭에서 다시 시작하세요.`);
				}
			}
			goto(`/w/${encodeURIComponent(id)}`);
		});

	const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
	const WHY_LABEL: Record<string, string> = { generate: '다시 뽑기 전', restore: '되돌리기 전' };
</script>

<div class="top">
	<a href="/">← 작품</a>
	<h1>{id} <span class="muted">초안 만들기</span></h1>
	<span class="dot" class:on={connected} title={connected ? '런타임 연결됨' : '런타임 연결 끊김'}></span>
	<span class="spacer"></span>
	<button class="primary" disabled={makingAny} onclick={runAuto}>{autoRunning ? '자동 생성 중…' : allGenerated ? '처음부터 다시 자동 생성' : '전체 초안 자동 생성'}</button>
	<button onclick={() => act(openSettings)}>{settings ? '설정 닫기' : '모델 설정'}</button>
	{#if jobs.length}
		<span class="status run" title={jobs.map((j) => `${label(j.stage)} · ${jobLabel(j)}`).join('\n')}>작업 {jobs.length}개</span>
		<button onclick={() => act(() => api.post(`${w(id)}/stop`))}>모두 멈추기</button>
	{/if}
</div>
{#if error}<p class="err bar">{error}</p>{/if}
{#if notice}<p class="muted bar">{notice}</p>{/if}

{#if settings}
	<div class="settings">
		{#key settings}
			<SettingsPanel
				config={settings}
				busy={makingAny}
				onsave={async (c: WorkConfig) => {
					await api.put(`${w(id)}/config`, c);
					settings = (await api.get<Snapshot>(w(id))).config;
				}}
			/>
		{/key}
	</div>
{/if}

{#if missing}
	<p class="bar">이 작품에는 초안이 없습니다. <a href={`/w/${encodeURIComponent(id)}`}>작품 화면으로</a></p>
{:else if view && cur}
	<div class="layout">
		<nav>
			<button class="stage" class:on={overview} onclick={openOverview}>
				<span>한 화면 요약</span>
				<span class="badges">
					{#if view.voicePreset}<span class="badge approved">{view.voicePreset}</span>{/if}
				</span>
			</button>
			{#each view.stages as s, i (s.id)}
				<button class="stage" class:on={!overview && s.id === selected} onclick={() => select(s.id)}>
					<span>{i + 1}. {s.label}</span>
					<span class="badges">
						{#if jobs.some((j) => j.stage === s.id)}<span class="badge run">작업 중</span>{/if}
						<span class="badge {s.status}">{STATUS_LABEL[s.status]}</span>
					</span>
				</button>
			{/each}
			<div class="final">
				<button class="primary" disabled={!allGenerated || makingAny} onclick={() => finalize(true)}>확정하고 첫 장면 쓰기</button>
				<button disabled={!allGenerated || makingAny} onclick={() => finalize(false)}>확정만</button>
				<p class="muted small">
					{allGenerated
						? `고친 내용이 있어도 바로 저장·승인 후 bible로 확정합니다. 첫 장면은 호출 많아야 ${FIRST_SCENE_MAX_CALLS}번입니다.`
						: '위의 "전체 초안 자동 생성"을 누르면 전제만으로 끝까지 만듭니다.'}
				</p>
				{#if problems.length}
					<div class="problems">
						<b>확정하지 못했습니다. 작품에는 아무것도 쓰지 않았습니다.</b>
						<ul>
							{#each problems as p, i (i)}<li>{p}</li>{/each}
						</ul>
					</div>
				{/if}
			</div>
		</nav>

		<main>
			{#if autoRunning}
				<div class="autobanner">
					<b>전체 초안 자동 생성 중</b> — {autoNote || '진행 중…'}
					<button class="small" onclick={() => act(() => api.post(`${w(id)}/stop`))}>멈추기</button>
				</div>
				{#each jobs.filter((j) => j.kind === 'auto') as j (j.job)}
					<pre class="stream">{streams[j.job]?.text || '모델 응답을 기다리는 중…'}</pre>
				{/each}
			{/if}
			{#if overview}
				<div class="stagehead">
					<h2>한 화면 요약</h2>
					{#if view.voicePreset}<span class="badge approved">문체 프리셋: {view.voicePreset}</span>{/if}
					{#if view.metrics}
						<span class="badge {view.metrics.pass ? 'approved' : 'stale'}">
							Lint {view.metrics.pass ? '통과' : '점검 필요'}
						</span>
					{/if}
				</div>
				{#if view.metrics}
					<div class="metricsbar">
						<span>동질화 <b>{view.metrics.homogeneity.pairwiseLexicalOverlap}</b></span>
						<span>대사 분산 <b>{view.metrics.homogeneity.dialogueLengthStd}</b></span>
						<span>인물 활용 <b>{Math.round(view.metrics.cohesion.castUtilization * 100)}%</b></span>
						<span>관계 밀도 <b>{view.metrics.cohesion.relationDensity}</b></span>
						<span>문체 결함/1k <b>{view.metrics.style.defectsPer1kChars}</b></span>
					</div>
				{/if}
				{#if !allGenerated && !autoRunning}
					<p class="muted">아직 전체 초안이 만들어지지 않았습니다. 오른쪽 위의 <b>전체 초안 자동 생성</b>을 누르면 전제만으로 끝까지 자동으로 채워집니다.</p>
				{:else}
					{@const prem = stageVal('premise')}
					{@const wld = stageVal('world')}
					{@const chs = stageVal('characters')}
					{@const rel = stageVal('relations')}
					{@const plt = stageVal('plot')}
					{@const sty = stageVal('style')}
					<div class="summary-grid">
						<section class="scard">
							<div class="scard-head"><h3>전제 · 시점</h3><button class="small" onclick={() => select('premise')}>고치기</button></div>
							{#if prem}<p><b>{prem.title || '(가제 없음)'}</b> · {prem.genre || '-'} · {chs?.pov || prem.pov || '-'}</p><p class="muted small">{prem.premise}</p>{/if}
						</section>
						<section class="scard">
							<div class="scard-head"><h3>배경과 규칙 ({wld?.places.length ?? 0}곳 · {wld?.rules.length ?? 0}개)</h3><button class="small" onclick={() => select('world')}>고치기</button></div>
							{#if wld}
								<ul>{#each wld.rules as r, i (i)}<li><b>{r.title || `규칙 ${i + 1}`}</b>: {r.text}</li>{/each}</ul>
							{/if}
						</section>
						<section class="scard">
							<div class="scard-head"><h3>인물 ({chs?.characters.length ?? 0}명)</h3><button class="small" onclick={() => select('characters')}>고치기</button></div>
							{#if chs}
								<ul>{#each chs.characters as c, i (i)}<li><b>{c.name}</b>{c.major ? ' (주요)' : ''}: {c.summary}</li>{/each}</ul>
							{/if}
						</section>
						<section class="scard">
							<div class="scard-head"><h3>관계 ({rel?.relations.length ?? 0}쌍)</h3><button class="small" onclick={() => select('relations')}>고치기</button></div>
							{#if rel}
								<ul>{#each rel.relations as r, i (i)}<li><b>{r.a}–{r.b}</b>: {r.text}</li>{/each}</ul>
							{/if}
						</section>
						<section class="scard">
							<div class="scard-head"><h3>장별 아웃라인 ({plt?.chapters.length ?? 0}장)</h3><button class="small" onclick={() => select('plot')}>고치기</button></div>
							{#if plt}
								<ul>{#each plt.chapters as ch, i (i)}<li><b>{i + 1}장 {ch.title}</b> ({ch.points.length}항목): {ch.points[0] ?? ''}</li>{/each}</ul>
							{/if}
						</section>
						<section class="scard">
							<div class="scard-head"><h3>예시 대사 · 서술 원칙</h3><button class="small" onclick={() => select('style')}>고치기</button></div>
							{#if sty}
								<ul>{#each sty.examples as ex, i (i)}<li><b>{ex.character}</b>: "{ex.lines[0] ?? ''}" (총 {ex.lines.length}줄)</li>{/each}</ul>
							{/if}
						</section>
					</div>
				{/if}
			{:else}
			<div class="stagehead">
				<h2>{cur.label}</h2>
				<span class="badge {cur.status}">{STATUS_LABEL[cur.status]}</span>
				{#if cur.status === 'stale'}
					<span class="muted small">이 단계를 만들 때 참고한 '{labelOf(cur.staleBecause)}' 단계가 바뀌었습니다. 그대로 다시 승인하거나 다시 뽑으세요.</span>
				{/if}
			</div>

			{#if cur.blockedBy.length}
				<p class="warn">'{cur.blockedBy.map(labelOf).join("', '")}' 단계를 먼저 승인해야 만들 수 있습니다.</p>
			{:else if cur.recommend.length && cur.status !== 'approved'}
				<p class="warn">'{cur.recommend.map(labelOf).join("', '")}' 단계를 아직 승인하지 않았습니다. 지금 만들면 AI가 인물 이름을 지어 쓰고, 나중에 인물 단계와 이름이 어긋날 수 있습니다.</p>
			{/if}
			{#if cur.parts.length}
				<div class="gen">
					<input class="direction" bind:value={direction} placeholder="방향 한 줄 (비워도 됩니다)" aria-label="생성 방향" />
					{#each cur.parts as p (p.name)}
						<button class:primary={!p.generated} disabled={curMaking || cur.blockedBy.length > 0} onclick={() => generate(cur.parts.length > 1 ? p.name : undefined)}>
							{PART_LABEL[p.name] ? `${PART_LABEL[p.name]} ` : ''}{p.generated ? (keptIn(p.name).length ? `살린 ${keptIn(p.name).length}개 빼고 다시 뽑기` : '다시 뽑기') : '만들기'}
						</button>
						{#if p.stale}<span class="badge stale" title="앞 부분이 바뀌었습니다">{PART_LABEL[p.name]} 앞이 바뀜</span>{/if}
					{/each}
				</div>
			{/if}

			{#each jobs.filter((j) => j.stage === selected && j.kind !== 'chat') as j (j.job)}
				<div class="jobhead">
					<span class="muted small">{jobLabel(j)}</span>
					<button class="small" onclick={() => stopJob(j.job)}>멈추기</button>
				</div>
				<pre class="stream">{streams[j.job]?.text || '기다리는 중…'}</pre>
			{/each}
			{#if curMaking}<p class="muted small">이 단계를 만드는 동안에는 고칠 수 없습니다. 다른 단계는 고치고 대화할 수 있습니다.</p>{/if}

			{#if edit !== undefined}
				{#if cur.parts.some((p) => p.generated)}
					<p class="muted small">항목마다 '살리기'를 켜고 다시 뽑으면 그 항목은 그대로 두고 나머지만 새로 만듭니다. '이것만 다시'는 그 항목 하나만 만듭니다.{dirty ? ' 고친 것은 먼저 저장한 뒤 다시 뽑습니다.' : ''}</p>
				{/if}
				<StageEditor stage={selected} bind:value={edit} {names} disabled={curMaking} bind:keep onredo={cur.parts.length ? redoOne : undefined} tools={!curWhole} {busyKeys} />
				<div class="actions">
					<button disabled={!dirty || curMaking} onclick={() => act(save, '저장했습니다')}>저장</button>
					<button disabled={!dirty || curMaking} onclick={() => resetEdit(cur)}>고친 것 버리기</button>
					<button class="primary" disabled={makingAny} title={makingAny ? '만드는 중인 작업이 끝나야 승인할 수 있습니다' : ''} onclick={approve}>{dirty ? '저장하고 승인' : '승인'}</button>
					{#if cur.history.length}
						<select
							disabled={curMaking}
							onchange={(e) => {
								const v = (e.target as HTMLSelectElement).value;
								(e.target as HTMLSelectElement).value = '';
								if (v) restore(Number(v));
							}}
							aria-label="이전 결과로 되돌리기"
						>
							<option value="">이전 결과 {cur.history.length}개…</option>
							{#each [...cur.history].reverse() as h (h.index)}
								<option value={h.index}>{fmt(h.at)} ({WHY_LABEL[h.why] ?? h.why})</option>
							{/each}
						</select>
					{/if}
				</div>
			{:else if !curMaking}
				<p class="muted">아직 만들지 않았습니다. 위의 만들기를 누르세요.</p>
			{/if}
			{/if}
		</main>

		<aside>
			<section class="chat">
				<h3>AI와 이야기 <span class="muted small">값은 바꾸지 않습니다</span></h3>
				{#each cur.chat as t, i (i)}
					<div class="turn {t.role}"><b>{t.role === 'author' ? '나' : 'AI'}</b> {t.text}</div>
				{/each}
				{#if pending[selected]}<div class="turn author"><b>나</b> {pending[selected]}</div>{/if}
				{#each jobs.filter((j) => j.stage === selected && j.kind === 'chat') as j (j.job)}
					<div class="turn ai"><b>AI</b> {streams[j.job]?.text || '…'}</div>
				{/each}
				<textarea
					rows="3"
					bind:value={chatText}
					placeholder="예: 두 번째 인물이 너무 착하기만 한데, 어떻게 바꾸면 좋을까?"
					disabled={chatBusy}
					aria-label="AI에게 할 말"
					onkeydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendChat();
					}}
				></textarea>
				<div class="row">
					<button class="primary" disabled={chatBusy || !chatText.trim()} onclick={sendChat}>보내기</button>
					{#if cur.chat.length}<button disabled={chatBusy} onclick={clearChat}>대화 지우기</button>{/if}
				</div>
				{#if cur.chat.length && cur.parts.length}
					<div class="row">
						{#each cur.parts as p (p.name)}
							<button disabled={curMaking} onclick={() => generate(cur.parts.length > 1 ? p.name : undefined, true)}>
								이 대화로 {PART_LABEL[p.name] ? `${PART_LABEL[p.name]} ` : ''}{p.generated ? '다시 만들기' : '만들기'}
							</button>
						{/each}
					</div>
					<p class="muted small">합의한 내용을 지시에 실어 다시 만듭니다. 지금 값은 이전 결과로 보관됩니다.</p>
				{/if}
			</section>

		</aside>
	</div>
{:else if !error}
	<p class="muted bar">불러오는 중…</p>
{/if}

<style>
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
	.settings {
		max-width: 760px;
		margin: 12px auto;
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 12px 16px;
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
	.status.run {
		font-size: 12px;
		border-radius: 4px;
		padding: 1px 8px;
		background: var(--accent-weak);
		color: var(--accent);
	}
	.bar {
		margin: 8px 16px;
	}
	.layout {
		display: grid;
		grid-template-columns: 200px minmax(0, 1fr) 300px;
		gap: 16px;
		padding: 16px;
		align-items: start;
	}
	@media (max-width: 1100px) {
		.layout {
			grid-template-columns: 180px minmax(0, 1fr);
		}
		aside {
			grid-column: 1 / -1;
		}
	}
	@media (max-width: 700px) {
		.layout {
			grid-template-columns: 1fr;
		}
	}
	nav,
	aside {
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 8px;
	}
	nav {
		position: sticky;
		top: 64px;
	}
	aside {
		position: sticky;
		top: 64px;
		max-height: calc(100vh - 80px);
		overflow: auto;
	}
	.stage {
		display: flex;
		justify-content: space-between;
		align-items: center;
		width: 100%;
		margin: 2px 0;
		text-align: left;
	}
	.stage.on {
		border-color: var(--accent);
		background: var(--accent-weak);
	}
	.badge {
		font-size: 11px;
		border-radius: 4px;
		padding: 0 6px;
		background: var(--bg);
		color: var(--muted);
	}
	.badges {
		display: inline-flex;
		gap: 3px;
	}
	.badge.run {
		background: var(--accent-weak);
		color: var(--accent);
	}
	.jobhead {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-top: 8px;
	}
	.badge.generated {
		color: var(--accent);
	}
	.badge.approved {
		color: var(--ok);
	}
	.badge.stale {
		color: var(--soft);
	}
	.final {
		margin-top: 12px;
		border-top: 1px solid var(--line);
		padding-top: 8px;
	}
	.final button {
		width: 100%;
		margin-bottom: 4px;
	}
	.problems {
		color: var(--hard);
		font-size: 12px;
	}
	.problems ul {
		padding-left: 16px;
	}
	main {
		background: var(--panel);
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 12px 16px;
		min-width: 0;
	}
	.stagehead {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
	}
	h2 {
		font-size: 16px;
		margin: 0;
	}
	.gen {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		align-items: center;
		margin: 10px 0;
	}
	.direction {
		flex: 1;
		min-width: 200px;
	}
	.stream {
		white-space: pre-wrap;
		font-size: 12px;
		max-height: 260px;
		overflow: auto;
		background: var(--bg);
		border-radius: 6px;
		padding: 8px;
	}
	.actions {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		margin-top: 16px;
		position: sticky;
		bottom: 0;
		background: var(--panel);
		padding: 8px 0;
		border-top: 1px solid var(--line);
	}
	h3 {
		font-size: 13px;
		margin: 0 0 6px;
	}
	.small {
		font-size: 12px;
	}
	.chat {
		margin-bottom: 16px;
		padding-bottom: 8px;
		border-bottom: 1px solid var(--line);
	}
	.turn {
		font-size: 13px;
		margin: 6px 0;
		padding: 6px 8px;
		border-radius: 6px;
		white-space: pre-wrap;
	}
	.turn.author {
		background: var(--accent-weak);
	}
	.turn.ai {
		background: var(--bg);
	}
	.chat .row {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		margin: 6px 0;
	}
	.order {
		margin: 4px 0 4px 8px;
	}
	.warn {
		color: var(--warn, #b26a00);
		font-size: 0.9em;
		margin: 4px 0;
	}
	.autobanner {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 12px;
		margin-bottom: 10px;
		border: 1px solid var(--accent);
		background: var(--accent-weak);
		border-radius: 8px;
		font-size: 0.92em;
	}
	.metricsbar {
		display: flex;
		gap: 14px;
		flex-wrap: wrap;
		padding: 8px 12px;
		margin: 8px 0 12px;
		border: 1px solid var(--line);
		border-radius: 8px;
		font-size: 0.88em;
		background: var(--bg);
	}
	.summary-grid {
		display: grid;
		gap: 10px;
	}
	.scard {
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 10px 12px;
	}
	.scard-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 6px;
	}
	.scard-head h3 {
		margin: 0;
		font-size: 0.95em;
	}
	.scard ul {
		margin: 4px 0 0;
		padding-left: 18px;
		font-size: 0.9em;
	}
	.scard li {
		margin: 3px 0;
	}
</style>
