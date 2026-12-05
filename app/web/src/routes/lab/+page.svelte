<script lang="ts">
	import { goto } from '$app/navigation';
	import { api, type LabOverview } from '#lib/api.ts';

	const efforts = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
	let data = $state<LabOverview>();
	let error = $state('');
	let f = $state({
		title: '',
		aName: '지금 기본값',
		aRules: '',
		aVoice: '',
		aPolish: false,
		bName: '고친 안',
		bRules: '',
		bVoice: '',
		bPolish: false,
		fixtures: [] as string[],
		repeats: 2,
		backend: 'siwc',
		model: '',
		effort: ''
	});

	async function load() {
		try {
			data = await api.get<LabOverview>('/lab');
			f.aRules = data.defaults.rules;
			f.bRules = data.defaults.rules;
			f.fixtures = data.fixtures.filter((x) => !x.optIn).map((x) => x.id);
			f.repeats = data.defaults.repeats;
			f.backend = data.defaults.model.backend;
			f.model = data.defaults.model.model;
			f.effort = data.defaults.model.effort ?? '';
		} catch (e) {
			error = `런타임에 연결하지 못했습니다: ${(e as Error).message}`;
		}
	}
	load();

	const scenes = $derived(data?.fixtures.filter((x) => f.fixtures.includes(x.id)).reduce((s, x) => s + x.scenes.length, 0) ?? 0);
	const callsPerPair = $derived((f.aPolish ? 2 : 1) + (f.bPolish ? 2 : 1));
	const calls = $derived(scenes * callsPerPair * f.repeats);
	const same = $derived(f.aRules.trim() === f.bRules.trim() && f.aVoice === f.bVoice && f.aPolish === f.bPolish);

	function toggle(id: string) {
		f.fixtures = f.fixtures.includes(id) ? f.fixtures.filter((x) => x !== id) : [...f.fixtures, id];
	}

	async function create() {
		error = '';
		try {
			const r = await api.post<{ id: string }>('/lab', {
				title: f.title,
				a: { name: f.aName, rules: f.aRules, ...(f.aVoice ? { voicePreset: f.aVoice } : {}), ...(f.aPolish ? { polish: true } : {}) },
				b: { name: f.bName, rules: f.bRules, ...(f.bVoice ? { voicePreset: f.bVoice } : {}), ...(f.bPolish ? { polish: true } : {}) },
				fixtures: f.fixtures,
				repeats: f.repeats,
				model: { backend: f.backend, model: f.backend === 'mock' ? 'mock' : f.model, ...(f.effort ? { effort: f.effort } : {}) }
			});
			goto(`/lab/${encodeURIComponent(r.id)}`);
		} catch (e) {
			error = (e as Error).message;
		}
	}
</script>

<main>
	<p><a href="/">← 작품 목록</a></p>
	<h1>문체 실험</h1>
	<p class="muted">
		하네스 기본 집필 원칙의 두 안으로 같은 고정 장면을 쓰게 하고, 어느 쪽 글이 나은지 고릅니다. 표는 글이 아니라 안에 쌓입니다. 결과는 집계로만 보여 주고,
		기본값을 바꾸는 일은 직접 합니다.
	</p>
	{#if error}<p class="err">{error}</p>{/if}

	{#if data}
		{#if data.experiments.length}
			<ul>
				{#each data.experiments as x (x.id)}
					<li>
						<a href={`/lab/${encodeURIComponent(x.id)}`}>{x.title}</a>
						<span class="muted">
							{x.a} 대 {x.b} · {x.model.backend === 'mock' ? 'mock' : x.model.model} · 쌍 {x.done}/{x.total} · 표 {x.voted}
							{#if x.running}· 만드는 중{/if}
							{#if x.error}· <span class="err">멈춤</span>{/if}
						</span>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="muted">아직 실험이 없습니다.</p>
		{/if}

		<form
			onsubmit={(e) => {
				e.preventDefault();
				create();
			}}
		>
			<h2>새 실험</h2>
			<label>제목 <input bind:value={f.title} placeholder="예: 짧은 문장 연속 금지를 뺀 안" required /></label>

			<div class="two">
				<div>
					<label>A의 이름 <input bind:value={f.aName} /></label>
					<label>
						A의 문체 표본
						<select bind:value={f.aVoice}>
							<option value="">(없음)</option>
							{#each data.voicePresets ?? [] as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
						</select>
					</label>
					<label class="inline"><input type="checkbox" bind:checked={f.aPolish} /> A에 윤문 패스 적용 (호출 +1)</label>
					<label>A의 집필 원칙 <textarea rows="16" bind:value={f.aRules}></textarea></label>
				</div>
				<div>
					<label>B의 이름 <input bind:value={f.bName} /></label>
					<label>
						B의 문체 표본
						<select bind:value={f.bVoice}>
							<option value="">(없음)</option>
							{#each data.voicePresets ?? [] as p (p.id)}<option value={p.id}>{p.label}</option>{/each}
						</select>
					</label>
					<label class="inline"><input type="checkbox" bind:checked={f.bPolish} /> B에 윤문 패스 적용 (호출 +1)</label>
					<label>B의 집필 원칙 <textarea rows="16" bind:value={f.bRules}></textarea></label>
				</div>
			</div>
			<p class="muted small">
				두 칸 모두 지금의 기본 집필 원칙으로 채워 두었습니다. 집필 원칙, 문체 표본, 윤문 패스 적용 여부 가운데 한쪽 이상을 다르게 두어 비교할 수 있습니다.
			</p>

			<fieldset>
				<legend>고정 장면</legend>
				{#each data.fixtures.filter((x) => !x.optIn) as x (x.id)}
					<label class="inline">
						<input type="checkbox" checked={f.fixtures.includes(x.id)} onchange={() => toggle(x.id)} />
						{x.genre} · {x.title} (장면 {x.scenes.length}개)
					</label>
				{/each}
				{#if data.fixtures.some((x) => x.optIn)}
					<p class="muted small sub">
						원작 묶음: 저작권 보호기간이 끝난 실제 작품의 장면입니다. 고르면 장면마다 첫 판에 원작의 그 장면을 섞어 세 글로 보여 줍니다. 원작은 모델에게 보여 주지 않습니다.
					</p>
					{#each data.fixtures.filter((x) => x.optIn) as x (x.id)}
						<label class="inline">
							<input type="checkbox" checked={f.fixtures.includes(x.id)} onchange={() => toggle(x.id)} />
							{x.genre} · {x.title}{x.source ? ' (' + x.source.year + ')' : ''} (장면 {x.scenes.length}개)
							{#if x.referencesSeen}<span class="muted">· 이미 본 원작 {x.referencesSeen}개</span>{/if}
						</label>
					{/each}
					{#if data.fixtures.some((x) => x.optIn && x.referencesSeen && f.fixtures.includes(x.id))}
						<p class="muted small sub">이미 표를 던져 본 원작 장면은 다시 보면 알아볼 수 있어서, 원작과의 대결 집계에서는 빠집니다. 두 안끼리의 비교에는 그대로 셉니다.</p>
					{/if}
				{/if}
			</fieldset>

			<div class="row">
				<label class="inline">
					장면마다 쌍
					<select bind:value={f.repeats}>
						{#each [1, 2, 3] as n (n)}<option value={n}>{n}개</option>{/each}
					</select>
				</label>
				<label class="inline">
					모델
					<select bind:value={f.backend}>
						<option value="siwc">siwc</option>
						<option value="openrouter">openrouter</option>
						<option value="mock">mock (가짜 응답)</option>
					</select>
				</label>
				{#if f.backend !== 'mock'}
					<input bind:value={f.model} placeholder="모델 이름" />
					<select bind:value={f.effort}>
						{#each efforts as e (e)}<option value={e}>{e || '(effort 없음)'}</option>{/each}
					</select>
				{/if}
			</div>

			<p class="muted small">
				쌍 {scenes * f.repeats}개, 집필 호출 {calls}번입니다. 실험을 만드는 것만으로는 모델을 부르지 않습니다. 글은 실험 화면에서 따로 만듭니다.
			</p>
			{#if scenes && scenes * f.repeats < data.adopt.votes}
				<p class="muted small">
					집계가 한쪽을 앞선 안으로 내세우려면 승패가 갈린 표가 {data.adopt.votes}개 있어야 합니다. 이 설정은 쌍이 {scenes * f.repeats}개라서 거기에 닿지 못합니다. 장면마다 쌍을
					늘리면 닿을 수 있습니다.
				</p>
			{/if}
			{#if same}<p class="muted small">두 안의 집필 원칙이 같습니다. 한쪽을 고쳐야 만들 수 있습니다.</p>{/if}
			<button class="primary" disabled={!f.title.trim() || same || !scenes || (f.backend !== 'mock' && !f.model.trim())}>실험 만들기</button>
		</form>
	{/if}
</main>

<style>
	main {
		max-width: 960px;
		margin: 32px auto;
		padding: 0 16px 48px;
	}
	h2 {
		font-size: 15px;
		margin: 0 0 8px;
	}
	ul {
		padding-left: 18px;
	}
	li {
		margin: 6px 0;
	}
	form {
		margin-top: 24px;
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 12px 16px;
		background: var(--panel);
	}
	label {
		display: block;
		margin: 8px 0;
	}
	label > input:not([type='checkbox']) {
		width: 100%;
		box-sizing: border-box;
	}
	label.inline {
		display: inline-block;
		margin-right: 16px;
	}
	.two {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 16px;
	}
	textarea {
		font-size: 12.5px;
		line-height: 1.5;
	}
	fieldset {
		border: 1px solid var(--line);
		border-radius: 6px;
		margin: 8px 0;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
	}
	.small {
		font-size: 12px;
	}
	.sub {
		margin: 8px 0 2px;
	}
	@media (max-width: 720px) {
		.two {
			grid-template-columns: 1fr;
		}
	}
</style>
