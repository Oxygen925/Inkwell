<script lang="ts">
	import type { DraftPick } from '../api';

	// 후보를 카드로 나란히 보여 주고 하나를 고른다. 고른 뒤에도 답을 고칠 수 있다 (8부 7절)
	let { pick = $bindable(), disabled = false }: { pick: DraftPick; disabled?: boolean } = $props();

	const where = $derived.by(() => {
		const t = pick.target;
		switch (t.kind) {
			case 'trait':
				return `${t.character}의 특성 '${t.attr}'`;
			case 'secret':
				return `${t.owner}가 숨기는 사실 '${t.attr}' · 아는 사람: ${t.knownTo.join(', ') || '없음'}`;
			case 'beat':
				return `줄거리 마디 '${t.title}'`;
			case 'voice':
				return '문체 예문 (비워 두고 승인할 수 있습니다)';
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
			<button class="option" class:on={pick.answer === o} {disabled} onclick={() => (pick.answer = o)}>{o}</button>
		{/each}
	</div>
	<textarea rows={pick.target.kind === 'voice' ? 6 : 2} bind:value={pick.answer} placeholder="후보를 고르거나 직접 쓰세요" {disabled} aria-label="{pick.label} 답"></textarea>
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
