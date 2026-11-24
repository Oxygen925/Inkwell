<script lang="ts" module>
	/** 목록에서 i번째를 뺐을 때 살리기 키를 고친다: 그 항목은 빼고, 뒤 항목은 번호를 하나 당긴다 */
	export function shiftKeep(keep: string[], field: string, i: number): string[] {
		return keep.flatMap((k) => {
			const [f, idx] = k.split(':');
			if (f !== field || idx === undefined) return [k];
			const n = Number(idx);
			return n === i ? [] : [n > i ? `${f}:${n - 1}` : k];
		});
	}
</script>

<script lang="ts">
	// 항목 하나의 "살리기"와 "이것만 다시" (사용자 결정 2026-11-18: 항목 단위로 골라 다시 뽑기)
	let {
		key,
		keep = $bindable(),
		onredo,
		disabled = false,
		busyKeys = []
	}: { key: string; keep: string[]; onredo: (key: string) => void; disabled?: boolean; busyKeys?: string[] } = $props();

	const kept = $derived(keep.includes(key));
	/** 이 항목을 다시 만드는 중 */
	const running = $derived(busyKeys.includes(key));
</script>

<span class="tools">
	<label class:on={kept} title="다시 뽑기를 해도 이 항목은 그대로 둡니다">
		<input type="checkbox" checked={kept} disabled={disabled || running} onchange={() => (keep = kept ? keep.filter((k) => k !== key) : [...keep, key])} />
		살리기
	</label>
	{#if running}
		<span class="run">다시 만드는 중…</span>
	{:else}
		<button {disabled} title="이 항목 하나만 새로 만듭니다" onclick={() => onredo(key)}>이것만 다시</button>
	{/if}
</span>

<style>
	.tools {
		display: inline-flex;
		gap: 4px;
		align-items: center;
		font-size: 12px;
		flex: none;
	}
	label {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 1px 6px;
		cursor: pointer;
		white-space: nowrap;
	}
	label.on {
		border-color: var(--ok);
		color: var(--ok);
	}
	.run {
		color: var(--accent);
		white-space: nowrap;
	}
	button {
		font-size: 12px;
		padding: 1px 6px;
		white-space: nowrap;
	}
</style>
