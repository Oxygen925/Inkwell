<script lang="ts">
	import type { DraftPick, StageId, StageValues } from '../api';
	import Facts from './Facts.svelte';
	import ItemTools, { shiftKeep } from './ItemTools.svelte';
	import Names from './Names.svelte';
	import PickCard from './PickCard.svelte';
	import Texts from './Texts.svelte';
	import Titled from './Titled.svelte';

	// 단계 값을 칸별로 고친다 (사용자 결정 2026-11-16: 칸별 입력 폼). 인물은 이름으로 가리킨다
	let {
		stage,
		value = $bindable(),
		names,
		disabled = false,
		keep = $bindable([]),
		onredo,
		tools = false,
		busyKeys = []
	}: {
		stage: StageId;
		value: StageValues[StageId];
		names: string[];
		disabled?: boolean;
		/** 다시 뽑기에서 살릴 항목의 키 ("칸:번호") */
		keep?: string[];
		/** 그 항목 하나만 다시 만든다 */
		onredo?: (key: string) => void;
		/** 저장한 생성 결과가 있고 바쁘지 않을 때만 켠다 */
		tools?: boolean;
		/** 다시 만드는 중인 항목 */
		busyKeys?: string[];
	} = $props();
	const redo = (k: string) => onredo?.(k);
	/** 항목을 빼고, 그 뒤 항목의 살리기 표시 번호를 한 칸씩 당긴다 */
	function drop(list: unknown[], field: string, i: number) {
		list.splice(i, 1);
		keep = shiftKeep(keep, field, i);
	}

	const premise = $derived(value as StageValues['premise']);
	const world = $derived(value as StageValues['world']);
	const chars = $derived(value as StageValues['characters']);
	const rel = $derived(value as StageValues['relations']);
	const plot = $derived(value as StageValues['plot']);
	const style = $derived(value as StageValues['style']);
	const withPicks = $derived(value as { picks?: DraftPick[] });
</script>

<datalist id="draft-names">
	{#each names as n (n)}<option value={n}></option>{/each}
</datalist>

{#if stage === 'premise'}
	<label class="field">전제 <textarea rows="3" bind:value={premise.premise} {disabled}></textarea></label>
	<label class="field">제목 (비워도 됩니다) <input bind:value={premise.title} {disabled} /></label>
	<label class="field">장르 <input bind:value={premise.genre} {disabled} /></label>
	<label class="field">시점 요청 (예: 주인공 1인칭) <input bind:value={premise.pov} {disabled} /></label>
{:else if stage === 'world'}
	<h3>장소</h3>
	{#each world.places as p, i (i)}
		<div class="card">
			<div class="row">
				<input class="name" bind:value={p.name} placeholder="장소 이름" {disabled} aria-label="장소 이름" />
				{#if onredo}<ItemTools key="places:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
				<button class="x" {disabled} onclick={() => drop(world.places, "places", i)}>빼기</button>
			</div>
			<Names bind:items={p.aliases} label="다른 이름" {disabled} />
			<textarea rows="2" bind:value={p.summary} placeholder="한두 문장" {disabled} aria-label="장소 요약"></textarea>
			<Facts bind:items={p.traits} label="특성" {disabled} />
			<Facts bind:items={p.events} label="지난 일" {disabled} />
		</div>
	{/each}
	<button {disabled} onclick={() => world.places.push({ name: '', aliases: [], summary: '', traits: [], events: [] })}>+ 장소</button>
	<h3>세계 규칙</h3>
	<Titled bind:items={world.rules} label="규칙" {disabled} field="rules" bind:keep onredo={onredo ? redo : undefined} {tools} {busyKeys} />
{:else if stage === 'characters'}
	<div class="row">
		<span>시점 문장</span>
		{#if onredo}<ItemTools key="pov" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
	</div>
	<textarea rows="3" bind:value={chars.pov} {disabled} aria-label="시점 문장"></textarea>
	<h3>인물</h3>
	{#each chars.characters as c, i (i)}
		<div class="card">
			<div class="row">
				<input class="name" bind:value={c.name} placeholder="이름" {disabled} aria-label="인물 이름" />
				<label class="muted small"><input type="checkbox" bind:checked={c.major} {disabled} /> 주요 인물</label>
				{#if onredo}<ItemTools key="characters:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
				<button class="x" {disabled} onclick={() => drop(chars.characters, "characters", i)}>빼기</button>
			</div>
			<Names bind:items={c.aliases} label="부르는 이름" {disabled} />
			<textarea rows="2" bind:value={c.summary} placeholder="역할과 핵심 한두 문장" {disabled} aria-label="인물 요약"></textarea>
			<Facts bind:items={c.traits} label="특성" {disabled} />
			<label class="field small">
				속마음 (본인만 앎)
				<input value={c.inner ?? ''} oninput={(e) => (c.inner = (e.target as HTMLInputElement).value || undefined)} {disabled} />
			</label>
		</div>
	{/each}
	<button {disabled} onclick={() => chars.characters.push({ name: '', aliases: [], major: true, summary: '', traits: [] })}>+ 인물</button>
{:else if stage === 'relations'}
	<h3>관계 <span class="muted small">한 쌍은 한 번만</span></h3>
	{#each rel.relations as r, i (i)}
		<div class="card">
			<div class="row">
				<input list="draft-names" bind:value={r.a} placeholder="인물 A" {disabled} aria-label="인물 A" />
				<span>–</span>
				<input list="draft-names" bind:value={r.b} placeholder="인물 B" {disabled} aria-label="인물 B" />
				{#if onredo}<ItemTools key="relations:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
				<button class="x" {disabled} onclick={() => drop(rel.relations, "relations", i)}>빼기</button>
			</div>
			<textarea rows="2" bind:value={r.text} placeholder="A 쪽에서 본 관계" {disabled} aria-label="A 쪽에서 본 관계"></textarea>
			<textarea
				rows="2"
				value={r.textB ?? ''}
				oninput={(e) => (r.textB = (e.target as HTMLTextAreaElement).value || undefined)}
				placeholder="B 쪽에서 다르게 보이면 (비워도 됩니다)"
				{disabled}
				aria-label="B 쪽에서 본 관계"
			></textarea>
		</div>
	{/each}
	<button {disabled} onclick={() => rel.relations.push({ a: '', b: '', text: '' })}>+ 관계</button>
	<h3>숨기는 사실</h3>
	{#each rel.secrets as s, i (i)}
		<div class="card">
			<div class="row">
				<input list="draft-names" bind:value={s.owner} placeholder="누가" {disabled} aria-label="숨기는 인물" />
				<input bind:value={s.attr} placeholder="짧은 이름" {disabled} aria-label="숨기는 사실 이름" />
				{#if onredo}<ItemTools key="secrets:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
				<button class="x" {disabled} onclick={() => drop(rel.secrets, "secrets", i)}>빼기</button>
			</div>
			<textarea rows="2" bind:value={s.text} {disabled} aria-label="숨기는 사실"></textarea>
			<Names bind:items={s.knownTo} label="아는 사람" {disabled} />
		</div>
	{/each}
	<button {disabled} onclick={() => rel.secrets.push({ owner: '', attr: '', text: '', knownTo: [] })}>+ 숨기는 사실</button>
	<h3>호칭과 높임</h3>
	{#each rel.address as a, i (i)}
		<div class="card">
			<div class="row addr">
				<input list="draft-names" bind:value={a.from} placeholder="부르는 사람" {disabled} aria-label="부르는 사람" />
				<span>→</span>
				<input list="draft-names" bind:value={a.to} placeholder="듣는 사람" {disabled} aria-label="듣는 사람" />
				<select value={a.register ?? ''} onchange={(e) => (a.register = (e.target as HTMLSelectElement).value || undefined)} {disabled} aria-label="높임">
					<option value="">(높임)</option>
					<option>존댓말</option>
					<option>반말</option>
					<option>혼용</option>
				</select>
				{#if onredo}<ItemTools key="address:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
				<button class="x" {disabled} onclick={() => drop(rel.address, "address", i)}>×</button>
			</div>
			<Names bind:items={a.terms} label="호칭" {disabled} />
		</div>
	{/each}
	<button {disabled} onclick={() => rel.address.push({ from: '', to: '', terms: [] })}>+ 호칭</button>
{:else if stage === 'plot'}
	<h3>뼈대</h3>
	<Titled bind:items={plot.beats} label="마디" {disabled} field="beats" bind:keep onredo={onredo ? redo : undefined} {tools} {busyKeys} />
	<h3>장별 아웃라인</h3>
	{#each plot.chapters as c, i (i)}
		<div class="card">
			<div class="row">
				<input class="name" bind:value={c.title} placeholder="장 제목" {disabled} aria-label="장 제목" />
				{#if onredo}<ItemTools key="chapters:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
				<button class="x" {disabled} onclick={() => drop(plot.chapters, "chapters", i)}>빼기</button>
			</div>
			<Texts bind:items={c.points} label="일어나는 일" {disabled} />
		</div>
	{/each}
	<button {disabled} onclick={() => plot.chapters.push({ title: '', points: [] })}>+ 장</button>
{:else if stage === 'style'}
	<h3>인물별 예시</h3>
	{#each style.examples as ex, i (i)}
		<div class="card">
			<div class="row">
				<input list="draft-names" class="name" bind:value={ex.character} placeholder="인물" {disabled} aria-label="예시 인물" />
				{#if onredo}<ItemTools key="examples:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
				<button class="x" {disabled} onclick={() => drop(style.examples, "examples", i)}>빼기</button>
			</div>
			<Texts bind:items={ex.scenes} label="장면" rows={4} {disabled} />
			<Texts bind:items={ex.lines} label="대사" {disabled} />
		</div>
	{/each}
	<button {disabled} onclick={() => style.examples.push({ character: '', scenes: [], lines: [] })}>+ 인물 예시</button>
	<h3>서술 원칙</h3>
	<Titled bind:items={style.principles} label="원칙" {disabled} field="principles" bind:keep onredo={onredo ? redo : undefined} {tools} {busyKeys} />
	<h3>금지 표현</h3>
	{#each style.banned as b, i (i)}
		<div class="row">
			<input bind:value={b.phrase} placeholder="표현 (2자 이상)" {disabled} aria-label="금지 표현" />
			<span>→</span>
			<input
				value={b.replace ?? ''}
				oninput={(e) => (b.replace = (e.target as HTMLInputElement).value || undefined)}
				placeholder="바꿔 쓸 말 (3자 이상 표현만, 비워도 됨)"
				{disabled}
				aria-label="바꿔 쓸 말"
			/>
			{#if onredo}<ItemTools key="banned:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} />{/if}
			<button class="x" {disabled} onclick={() => drop(style.banned, "banned", i)}>×</button>
		</div>
	{/each}
	<button {disabled} onclick={() => style.banned.push({ phrase: '' })}>+ 금지 표현</button>
{/if}

{#if stage !== 'premise' && withPicks.picks?.length}
	<h3>{stage === 'questions' ? '질문' : '후보'}</h3>
	{#each withPicks.picks as _, i (i)}
		{#if onredo}<div class="picktools"><ItemTools key="picks:{i}" bind:keep onredo={redo} disabled={!tools} {busyKeys} /></div>{/if}
		<PickCard bind:pick={withPicks.picks[i]!} {disabled} />
	{/each}
{/if}

<style>
	h3 {
		font-size: 14px;
		margin: 18px 0 6px;
	}
	.card {
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 8px;
		margin: 8px 0;
	}
	.row {
		display: flex;
		gap: 6px;
		align-items: center;
		margin: 4px 0;
		flex-wrap: wrap;
	}
	.name {
		font-weight: 600;
		flex: 1;
		min-width: 120px;
	}
	.field {
		display: block;
		margin: 6px 0;
	}
	.field input {
		width: 100%;
		box-sizing: border-box;
	}
	.small {
		font-size: 12px;
	}
	.x {
		padding: 2px 8px;
	}
	.picktools {
		margin: 10px 0 -6px;
	}
	.addr input {
		width: 110px;
	}
</style>
