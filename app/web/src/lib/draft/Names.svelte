<script lang="ts">
	// 이름 목록을 쉼표로 고친다 (별칭, 아는 사람, 호칭). 이름 안에는 쉼표를 쓰지 않는다
	let { items = $bindable(), label, disabled = false }: { items: string[]; label: string; disabled?: boolean } = $props();
</script>

<label class="names">
	<span class="muted">{label}</span>
	<input
		value={items.join(', ')}
		onchange={(e) => (items = (e.target as HTMLInputElement).value.split(',').map((s) => s.trim()).filter(Boolean))}
		placeholder="쉼표로 나눠 적기"
		{disabled}
	/>
</label>

<style>
	.names {
		display: flex;
		gap: 6px;
		align-items: center;
		margin: 3px 0;
		font-size: 12px;
	}
	input {
		flex: 1;
	}
</style>
