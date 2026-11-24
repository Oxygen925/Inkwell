<script lang="ts">
	import type { TitledText } from '../api';
	import ItemTools, { shiftKeep } from './ItemTools.svelte';

	// 짧은 이름과 문장의 목록 (규칙, 줄거리 마디, 서술 원칙). field가 있으면 줄마다 살리기·이것만 다시를 단다
	let {
		items = $bindable(),
		label,
		disabled = false,
		field,
		keep = $bindable([]),
		onredo,
		tools = false,
		busyKeys = []
	}: {
		items: TitledText[];
		label: string;
		disabled?: boolean;
		field?: string;
		keep?: string[];
		onredo?: (key: string) => void;
		tools?: boolean;
		busyKeys?: string[];
	} = $props();
</script>

<div class="titled">
	<div class="head">
		<span class="muted">{label}</span>
		<button {disabled} onclick={() => items.push({ title: '', text: '' })}>+ 추가</button>
	</div>
	{#each items as t, i (i)}
		<div class="row">
			<input class="title" value={t.title ?? ''} oninput={(e) => (t.title = (e.target as HTMLInputElement).value)} placeholder="짧은 이름" {disabled} aria-label="{label} 이름" />
			<textarea rows="2" bind:value={t.text} {disabled} aria-label="{label} 문장"></textarea>
			<button class="x" {disabled} title="빼기" onclick={() => {
				items.splice(i, 1);
				if (field) keep = shiftKeep(keep, field, i);
			}}>×</button>
		</div>
		{#if field && onredo}
			<div class="tools"><ItemTools key="{field}:{i}" bind:keep {onredo} disabled={!tools} {busyKeys} /></div>
		{/if}
	{/each}
</div>

<style>
	.titled {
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
		margin: 4px 0 0;
		align-items: start;
	}
	.tools {
		margin: 2px 0 6px 134px;
	}
	.title {
		width: 130px;
		flex: none;
	}
	.x {
		flex: none;
		padding: 2px 8px;
	}
</style>
