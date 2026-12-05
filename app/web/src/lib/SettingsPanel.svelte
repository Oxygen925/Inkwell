<script lang="ts">
	import { api, type RoleModel, type VoicePresetInfo, type WorkConfig } from './api';

	let { config, busy, onsave }: { config: WorkConfig; busy: boolean; onsave: (c: WorkConfig) => Promise<void> } = $props();

	// 처음 값을 복사해 고친다. 바깥 config가 바뀌면 부모가 {#key}로 다시 만든다
	// svelte-ignore state_referenced_locally
	let c = $state<WorkConfig>(structuredClone($state.snapshot(config)) as WorkConfig);
	let msg = $state('');
	let presets = $state<VoicePresetInfo[]>([]);
	api.get<VoicePresetInfo[]>('/style/presets')
		.then((list) => (presets = list))
		.catch(() => {});
	const roles = ['plan', 'write', 'review', 'extract', 'summarize'] as const;
	const roleLabel = { plan: '기획', write: '집필', review: '검수', extract: '추출', summarize: '요약' };
	const efforts = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
	// 선택 역할 (따로 정하지 않으면 집필 역할의 모델을 쓴다)
	const extraRoles = ['draft', 'polish'] as const;
	const extraLabel = { draft: '초안 생성', polish: '문체 윤문' };
	const fallback = { draft: 'write', polish: 'write' } as const;

	function setAll(field: keyof RoleModel, v: string) {
		for (const r of roles) (c.models[r] as unknown as Record<string, string | undefined>)[field] = v || undefined;
	}
	async function save() {
		msg = '';
		try {
			const out = $state.snapshot(c) as WorkConfig;
			// effort를 비우면 보내지 않는다
			for (const r of roles) if (!out.models[r].effort) delete out.models[r].effort;
			for (const r of extraRoles) if (out.models[r] && !out.models[r].effort) delete out.models[r].effort;
			if (!out.style.voicePreset) delete out.style.voicePreset;
			await onsave(out);
			msg = '저장했습니다';
		} catch (e) {
			msg = (e as Error).message;
		}
	}
</script>

<section>
	<h3>작품</h3>
	<label>제목 <input bind:value={c.title} /></label>
</section>

<section>
	<h3>역할별 모델</h3>
	<table>
		<tbody>
			{#each roles as r (r)}
				<tr>
					<td>{roleLabel[r]}</td>
					<td>
						<select bind:value={c.models[r].backend}>
							<option value="siwc">siwc</option>
							<option value="openrouter">openrouter</option>
							<option value="mock">mock</option>
						</select>
					</td>
					<td><input bind:value={c.models[r].model} /></td>
					<td>
						<select value={c.models[r].effort ?? ''} onchange={(e) => (c.models[r].effort = (e.target as HTMLSelectElement).value || undefined)}>
							{#each efforts as e (e)}<option value={e}>{e || '(없음)'}</option>{/each}
						</select>
					</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<button onclick={() => { setAll('backend', c.models.write.backend); setAll('model', c.models.write.model); setAll('effort', c.models.write.effort ?? ''); }}>집필 설정을 모든 역할에</button>
</section>

<section>
	<h3>선택 역할 모델 (초안 · 윤문)</h3>
	<p class="muted small">따로 정하지 않으면 집필 역할의 모델을 씁니다.</p>
	<table>
		<tbody>
			{#each extraRoles as r (r)}
				{@const m = c.models[r]}
				<tr>
					<td>{extraLabel[r]}</td>
					<td>
						<label class="inline"
							><input
								type="checkbox"
								checked={!!m}
								onchange={(e) => {
									if ((e.target as HTMLInputElement).checked) c.models[r] = structuredClone($state.snapshot(c.models[fallback[r]]));
									else delete c.models[r];
								}}
							/> 따로 정함</label
						>
					</td>
					{#if m}
						<td>
							<select bind:value={m.backend}>
								<option value="siwc">siwc</option>
								<option value="openrouter">openrouter</option>
								<option value="mock">mock</option>
							</select>
						</td>
						<td><input bind:value={m.model} /></td>
						<td>
							<select value={m.effort ?? ''} onchange={(e) => (m.effort = (e.target as HTMLSelectElement).value || undefined)}>
								{#each efforts as e (e)}<option value={e}>{e || '(없음)'}</option>{/each}
							</select>
						</td>
					{:else}
						<td colspan="3" class="muted">{roleLabel[fallback[r]]} 모델: {c.models[fallback[r]].model}</td>
					{/if}
				</tr>
			{/each}
		</tbody>
	</table>
</section>

<section>
	<h3>게이트 (켜면 그 자리에서 기다립니다)</h3>
	<label><input type="checkbox" bind:checked={c.gates.contract} /> 장면 계약 승인 (기획 뒤, 집필 전)</label>
	<label><input type="checkbox" bind:checked={c.gates.chapter} /> 챕터 수용 (챕터가 닫힌 뒤)</label>
	<label><input type="checkbox" bind:checked={c.gates.conflict} /> 설정 충돌 (결정될 때까지 다음 장면을 쓰지 않음)</label>
	<label><input type="checkbox" bind:checked={c.gates.newEntity} /> 주요 신규 인물 (켜면 계약에 없던 새 인물을 검토로 보내고 기다림. 끄면 자동 추가)</label>
	<label><input type="checkbox" bind:checked={c.gates.outline} /> 아웃라인 승인 (기획 전. 내용이 바뀌면 다시 승인)</label>
</section>

<section>
	<h3>아웃라인</h3>
	<label title="챕터가 닫힐 때마다 지금까지의 이야기와 뒤 장의 항목을 견줘, 맞지 않게 된 항목을 고칩니다. 아직 쓰기 시작하지 않은 장만 고치고, 줄거리 뼈대와 결말은 건드리지 않습니다. 바꾸기 전의 판과 까닭은 bible 탭의 아웃라인 아래에 남습니다. 아웃라인 승인 게이트가 켜져 있어도 이 갱신은 멈추지 않습니다">
		<input type="checkbox" checked={c.outlineUpdate !== false} onchange={(e) => (c.outlineUpdate = e.currentTarget.checked)} /> 챕터를 닫을 때 뒤 장의 아웃라인을 자동으로 고침 (호출 1개)
	</label>
</section>

<section>
	<h3>장면과 한도</h3>
	<div class="grid">
		<label>목표 글자 <input type="number" bind:value={c.length.target} /></label>
		<label>최대 글자 <input type="number" bind:value={c.length.max} /></label>
		<label>챕터당 장면 상한 <input type="number" min="1" bind:value={c.chapterMaxScenes} /></label>
		<label>잘린 응답 이어 쓰기 상한 <input type="number" min="0" bind:value={c.limits.continueMax} /></label>
		<label>장면당 수리 호출 <input type="number" min="0" bind:value={c.limits.repairCalls} /></label>
		<label title="검수가 시나리오 단계의 오류를 지목하면 기획으로 돌아가 시나리오를 고쳐 쓰고 다시 집필합니다. 비워 두면 2번입니다">시나리오 다시 쓰기 상한 <input type="number" min="0" placeholder="2" bind:value={c.limits.replanMax} /></label>
		<label>연속 hard 정지 <input type="number" min="1" bind:value={c.limits.hardStreak} /></label>
		<label>검토 대기열 상한 <input type="number" min="1" bind:value={c.queueMax} /></label>
	</div>
</section>

<section>
	<h3>문체 교정</h3>
	<label><input type="checkbox" bind:checked={c.style.enabled} /> 문체 교정 지침 사용 (반복되는 문체 지적을 다음 장면에 반영)</label>
	<label title="검수·수리 뒤 수용 직전에 사건·사실·화자 표식은 유지한 채 AI투와 리듬만 다듬습니다. 안전 검사를 통과할 때만 적용합니다">
		<input type="checkbox" checked={!!c.style.polish} onchange={(e) => (c.style.polish = e.currentTarget.checked)} /> 수용 전 문체 윤문 패스 사용 (장면당 호출 +1)
	</label>
	<label>
		내장 문체 표본
		<select value={c.style.voicePreset ?? ''} onchange={(e) => (c.style.voicePreset = (e.target as HTMLSelectElement).value || undefined)}>
			<option value="">(사용 안 함)</option>
			{#each presets as p (p.id)}
				<option value={p.id}>{p.label}</option>
			{/each}
		</select>
	</label>
	{#if c.style.voicePreset}
		{@const chosen = presets.find((p) => p.id === c.style.voicePreset)}
		{#if chosen}<p class="muted small">{chosen.description}</p>{/if}
	{/if}
	<p class="muted small">작품의 <code>bible/voice.md</code>에 직접 쓴 문체 예문이 있으면 작가 예문이 항상 우선합니다.</p>
</section>

<section>
	<h3>토큰 예산과 조립</h3>
	<div class="grid">
		<label>컨텍스트 한도 <input type="number" min="1000" bind:value={c.budget.contextLimit} /></label>
		<label>안전 여유 (비율) <input type="number" min="0" max="0.5" step="0.01" bind:value={c.budget.margin} /></label>
		<label>출력 몫: 집필 <input type="number" min="0" bind:value={c.budget.outputWrite} /></label>
		<label>출력 몫: 그 밖 <input type="number" min="0" bind:value={c.budget.outputOther} /></label>
		<label>글자당 토큰 출발값 <input type="number" min="0.1" max="3" step="0.01" bind:value={c.budget.tokensPerChar} /></label>
		<label>요약 구역 위 계단 <input type="number" min="100" bind:value={c.budget.summaryUpper} /></label>
		<label>요약 구역 아래 계단 <input type="number" min="50" bind:value={c.budget.summaryLower} /></label>
		<label>엔티티당 사실 <input type="number" min="1" bind:value={c.budget.factsPerEntity} /></label>
	</div>
	<p class="muted">글자당 토큰은 실제 사용량으로 보정한 값을 다음 장면부터 씁니다. 요약 구역은 위 계단을 넘을 때만 아래 계단까지 줄입니다(프롬프트 캐시).</p>
</section>

<section>
	<h3>줄기·재주입·보존</h3>
	<div class="grid">
		<label>멈춘 줄기 표시 (장면) <input type="number" min="1" bind:value={c.threads.idleWarn} /></label>
		<label>멈춘 줄기 경고 (장면) <input type="number" min="1" bind:value={c.threads.idleAlert} /></label>
		<label>설정 재주입 장면 수 <input type="number" min="0" bind:value={c.reinforce.scenes} /></label>
		<label>재주입 글자 상한 <input type="number" min="100" bind:value={c.reinforce.maxChars} /></label>
		<label>스냅숏 간격 (노드) <input type="number" min="0" bind:value={c.retention.snapshotEvery} /></label>
		<label>호출 전문 보존 (실행) <input type="number" min="1" bind:value={c.retention.keepRuns} /></label>
	</div>
</section>

<div class="row">
	<button class="primary" disabled={busy} onclick={save}>저장</button>
	{#if busy}<span class="muted">실행 중에는 저장할 수 없습니다</span>{/if}
	{#if msg}<span class="muted">{msg}</span>{/if}
</div>

<style>
	section {
		margin-bottom: 16px;
	}
	h3 {
		font-size: 13px;
		margin: 0 0 6px;
	}
	label {
		display: block;
		margin: 3px 0;
	}
	table {
		border-collapse: collapse;
		margin-bottom: 6px;
	}
	td {
		padding: 2px 4px 2px 0;
	}
	td input {
		width: 130px;
	}
	.small {
		font-size: 12px;
		margin: 0 0 4px;
	}
	label.inline {
		display: inline;
		white-space: nowrap;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 2px 12px;
	}
	.grid input {
		width: 70px;
	}
	.row {
		display: flex;
		gap: 8px;
		align-items: center;
	}
</style>
