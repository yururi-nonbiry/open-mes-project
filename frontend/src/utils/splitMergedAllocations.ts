import type { MaterialAllocation } from '../types/production';

/**
 * 統合計画への引当を、統合元の計画ごとの行に按分する(表示専用)。
 * 納期の早い計画から、その計画の所要数量まで順に割り当て、超えた分(追加ピッキング等)は最後の計画に加える。
 * 同じ部品の引当が複数あるとき(倉庫違いなど)は、引当日時の古い順に続けて割り当てる。
 * 統合元がない引当はそのまま返す。
 */
export function splitMergedAllocations(allocations: MaterialAllocation[]): MaterialAllocation[] {
  // (統合計画, 部品)ごとの、統合元の計画の残り所要数量
  const remaining = new Map<string, number[]>();
  const sorted = [...allocations].sort((a, b) => (a.allocation_datetime || '').localeCompare(b.allocation_datetime || ''));
  const splitsById = new Map<string, MaterialAllocation[]>();

  for (const alloc of sorted) {
    const sources = alloc.merged_from ?? [];
    if (sources.length === 0) continue;
    const key = `${alloc.production_plan}__${alloc.material_code}`;
    if (!remaining.has(key)) remaining.set(key, sources.map((s) => Number(s.required_quantity) || 0));
    const caps = remaining.get(key)!;

    let left = Number(alloc.allocated_quantity) || 0;
    const rows: MaterialAllocation[] = [];
    sources.forEach((src, i) => {
      const isLast = i === sources.length - 1;
      const qty = isLast ? left : Math.min(left, caps[i]);
      caps[i] -= Math.min(qty, caps[i]);
      left -= qty;
      if (qty <= 0) return;
      rows.push({
        ...alloc,
        id: `${alloc.id}::${src.id}`,
        split_of: alloc.id,
        production_plan: src.id,
        production_plan_name: src.plan_name,
        allocated_quantity: Math.round(qty * 1000) / 1000,
      });
    });
    if (rows.length > 0) splitsById.set(alloc.id, rows);
  }

  return allocations.flatMap((alloc) => splitsById.get(alloc.id) ?? [alloc]);
}
