<script lang="ts">
	import type { Fact } from '../api';

	// 속성 이름과 값의 목록. 한 칸에 한 줄
	let { items = $bindable(), label, disabled = false }: { items: Fact[]; label: string; disabled?: boolean } = $props();
</script>

<div class="facts">
	<div class="head">
		<span class="muted">{label}</span>
		<button {disabled} onclick={() => items.push({ attr: '', value: '' })}>+ 추가</button>
	</div>
	{#each items as f, i (i)}
		<div class="row">
			<input class="attr" bind:value={f.attr} placeholder="속성" {disabled} aria-label="{label} 속성 이름" />
			<textarea rows="1" bind:value={f.value} placeholder="값" {disabled} aria-label="{label} 값"></textarea>
			<button class="x" {disabled} title="빼기" onclick={() => items.splice(i, 1)}>×</button>
		</div>
	{/each}
</div>

<style>
	.facts {
		margin: 6px 0;
	}
	.head {
		display: flex;
		justify-content: space-between;
		align-items: center;
		font-size: 12px;
	}
	.row {
		display: flex;
		gap: 4px;
		margin: 3px 0;
		align-items: start;
	}
	.attr {
		width: 110px;
		flex: none;
	}
	.x {
		flex: none;
		padding: 2px 8px;
	}
</style>
