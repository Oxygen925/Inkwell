<script lang="ts">
	// 글 목록 (장면, 대사, 장의 일 같은 것)
	let { items = $bindable(), label, rows = 1, disabled = false }: { items: string[]; label: string; rows?: number; disabled?: boolean } = $props();
</script>

<div class="texts">
	<div class="head">
		<span class="muted">{label}</span>
		<button {disabled} onclick={() => items.push('')}>+ 추가</button>
	</div>
	{#each items as _, i (i)}
		<div class="row">
			<textarea {rows} bind:value={items[i]} {disabled} aria-label="{label} {i + 1}"></textarea>
			<button class="x" {disabled} title="빼기" onclick={() => items.splice(i, 1)}>×</button>
		</div>
	{/each}
</div>

<style>
	.texts {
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
	.x {
		flex: none;
		padding: 2px 8px;
	}
</style>
