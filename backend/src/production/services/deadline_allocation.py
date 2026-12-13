"""
納期の期間を指定して、材料がある生産計画を納期の早い順に引き当てる。

- 期間内に納期がある計画を、納期順に1件ずつ見ていく。未引当の所要がすべて在庫で賄える計画だけを引き当てる
  (在庫が足りない計画は引き当てず、在庫を残して後ろの計画に回す)。
- merge=True のときは、同一品番(+用途)の計画をまとめた統合計画の単位でも在庫を判定する。
  まとめて賄えないときは、計画ごとに判定し直す。
- dry_run=True のときは、実際に引き当てる場合と同じ処理を行って結果だけを返し、DBは元に戻す(確認画面用)。
"""

from django.db import transaction

from ..models import ProductionPlan
from .allocation import allocate_materials_service
from .bulk_allocation import NOT_ALLOCATABLE_STATUSES, AllocationState, build_auto_allocations, get_allocation_overview
from .merge import _order_key, find_merge_groups, merge_plans


class _GroupNotAllocatable(Exception):
    """統合計画を引き当てられなかった(統合ごと取り消して、計画ごとに判定し直す)。"""


def find_deadline_plans(date_from, date_to, queryset=None, plan_ids=None):
    """
    納期(完了予定日)が期間内にある、引当の対象になりうる計画を納期順に返す。
    queryset を渡すと、その中(画面の検索条件で絞り込んだ計画)だけを対象にする。plan_ids を渡すと、その計画だけを対象にする。
    """
    base = ProductionPlan.objects.all() if queryset is None else queryset
    if plan_ids is not None:
        base = base.filter(pk__in=plan_ids)
    plans = (
        base.filter(planned_end_datetime__date__gte=date_from, planned_end_datetime__date__lte=date_to)
        .exclude(status__in=NOT_ALLOCATABLE_STATUSES)
        .select_related("product")
    )
    return sorted(plans, key=_order_key)


def _result(plan, **kwargs):
    row = {
        "plan_id": plan.id,
        "plan_name": plan.plan_name,
        "product_code": plan.product_id or "",
        "product_name": plan.product.name if plan.product else "",
        "planned_quantity": plan.planned_quantity,
        "planned_end_datetime": plan.planned_end_datetime,
        "status": "skipped",
        "message": "",
        "allocated_count": 0,
        "merged_from": [],
        # 画面でチェックした計画を指定して引き当てるときのキー(統合の場合は統合元の計画)
        "source_plan_ids": [plan.id],
    }
    row.update(kwargs)
    return row


def _allocate_if_covered(plan):
    """未引当の所要がすべて在庫で賄えるときだけ引き当てる。結果の行を返す。"""
    overview = get_allocation_overview(plan)
    state = overview["state"]
    if state == AllocationState.NO_MASTER:
        return _result(plan, message="構成マスター(BOM)が登録されていません。")
    if state == AllocationState.NO_PARTS:
        return _result(plan, message="所要部品がありません。")
    if state == AllocationState.ALLOCATED:
        return _result(plan, message="すべて引当済みです。")
    if state == AllocationState.SHORTAGE:
        return _result(plan, message="在庫が不足しています: " + "、".join(overview["shortage_parts"]))
    allocations = build_auto_allocations(plan)
    if not allocations:
        return _result(plan, message="引当可能な在庫がありません。")
    try:
        summary = allocate_materials_service(plan, allocations)
    except ValueError as e:
        return _result(plan, status="error", message=str(e))
    return _result(plan, status="success", message="引き当てます。", allocated_count=len(summary))


def _allocate_group(group):
    """同一品番の計画を統合して引き当てる。引き当てられなければ _GroupNotAllocatable(統合も取り消される)。"""
    try:
        with transaction.atomic():
            merged = merge_plans(group)
            row = _allocate_if_covered(merged)
            if row["status"] != "success":
                raise _GroupNotAllocatable(row["message"])
    except (ValueError, _GroupNotAllocatable) as e:
        raise _GroupNotAllocatable(str(e)) from None
    merged.refresh_from_db()
    row.update(
        plan_id=merged.id,
        plan_name=merged.plan_name,
        product_code=merged.product_id or "",
        product_name=group[0].product.name if group[0].product else "",
        planned_quantity=merged.planned_quantity,
        planned_end_datetime=merged.planned_end_datetime,
        merged_from=[p.plan_name for p in group],
        source_plan_ids=[p.id for p in group],
        message=f"{len(group)}件の計画を統合して引き当てます。",
    )
    return row


def allocate_by_deadline(date_from, date_to, merge=False, dry_run=True, queryset=None, plan_ids=None):
    """
    期間内の計画を納期順に引き当て、計画ごとの結果のリストを返す。dry_run のときはDBを変更しない。
    queryset: 対象を絞り込んだ計画(画面の検索条件)。plan_ids: 対象にする計画(チェックした計画)。
    """
    results = []
    with transaction.atomic():
        plans = find_deadline_plans(date_from, date_to, queryset, plan_ids)
        group_of = {}
        if merge:
            for group in find_merge_groups(plans):
                for p in group:
                    group_of[p.id] = group
        done = set()
        for plan in plans:
            if plan.id in done:
                continue
            group = group_of.get(plan.id)
            if group:
                done.update(p.id for p in group)
                try:
                    results.append(_allocate_group(group))
                    continue
                except _GroupNotAllocatable:
                    pass  # 統合では賄えない。計画ごとに判定する
                for p in group:
                    results.append(_allocate_single(p))
                continue
            done.add(plan.id)
            results.append(_allocate_single(plan))
        if dry_run:
            transaction.set_rollback(True)
    return results


def _allocate_single(plan):
    with transaction.atomic():
        row = _allocate_if_covered(plan)
        if row["status"] == "error":
            transaction.set_rollback(True)
    return row

