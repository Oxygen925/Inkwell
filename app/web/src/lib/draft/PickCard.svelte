<script lang="ts">
	import type { DraftPick } from '../api';

	// 후보를 카드로 나란히 보여 주고 하나를 고른다. 고른 뒤에도 답을 고칠 수 있다 (8부 7절)
	let { pick = $bindable(), disabled = false }: { pick: DraftPick; disabled?: boolean } = $props();

	// 숨기는 사실 후보는 비워 둘 수 있다. 고른 후보를 다시 누르면 고르지 않은 것으로 돌아간다 (사용자 결정 2026-11-28)
	const optional = $derived(pick.target.kind === 'secret');
	const where = $derived.by(() => {
		const t = pick.target;
		switch (t.kind) {
			case 'trait':
				return `${t.character}의 특성 '${t.attr}'`;
			case 'secret':
				return `${t.owner}가 숨기는 사실 '${t.attr}' · 아는 사람: ${t.knownTo.join(', ') || '없음'} · 비워 두면 비밀을 두지 않습니다`;
			case 'beat':
				return `줄거리 마디 '${t.title}'`;
			default:
				return '';
		}
	});
</script>

<div class="pick">
	<div class="label">{pick.label}</div>
	{#if where}<div class="muted where">{where}</div>{/if}
	<div class="options">
		{#each pick.options as o, i (i)}
			<button class="option" class:on={pick.answer === o} {disabled} onclick={() => (pick.answer = optional && pick.answer === o ? '' : o)}>{o}</button>
		{/each}
	</div>
	<textarea rows={2} bind:value={pick.answer} placeholder={optional ? '후보를 고르거나 직접 쓰세요. 비워 두면 비밀이 없습니다' : '후보를 고르거나 직접 쓰세요'} {disabled} aria-label="{pick.label} 답"></textarea>
</div>

<style>
	.pick {
		border: 1px solid var(--line);
		border-radius: 8px;
		padding: 10px;
		margin: 10px 0;
	}
	.label {
		font-weight: 600;
	}
	.where {
		font-size: 12px;
	}
	.options {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: 6px;
		margin: 8px 0;
	}
	.option {
		text-align: left;
		white-space: pre-wrap;
		padding: 8px;
		line-height: 1.5;
	}
	.option.on {
		border-color: var(--accent);
		background: var(--accent-weak);
	}
</style>
