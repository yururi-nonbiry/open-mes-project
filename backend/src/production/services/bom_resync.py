"""
BOMマスターの変更を、未着手の生産計画の所要部品へまとめて反映する。

所要部品は計画作成時のコピーのため、BOMマスターを変えても既存の計画は変わらない。
計画ごとの手編集とBOMの変更は区別できないので自動では反映せず、差異を管理者に示して、選んだ計画だけを読み込み直す。
"""

import logging
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction

from base import feature_settings
from base.feature_settings import apply_terms
from master.models import BillOfMaterial, Item

from ..models import ProductionPlan
from .intermediates import (
    auto_arrange_intermediates,
    can_convert_to_expand,
    convert_to_expand,
    material_required_quantities,
    trim_child_plans,
)
from .materials import expanded_bom_quantities, normal_allocations, snapshot_plan_materials

logger = logging.getLogger(__name__)


def reload_blocker(plan):
    """部品構成をBOMマスターから読み込み直せない理由。読み込み直せる場合は None。"""
    # 統合計画の所要部品は元計画の(計画ごとに編集した)所要量の合計のため、BOMマスターの構成で上書きさせない
    if plan.merged_plans.exists():
        return "統合計画の部品構成は初期化できません。変更する場合は統合を解除してください。"
    # 引当が残っていると、引当と構成が食い違う
    if normal_allocations(plan.material_allocations.all()).exists():
        return apply_terms("部品の引当がある生産計画の部品構成は初期化できません。先に引当を解除してください。")
    return None


def _bulk_blocker(plan):
    """一括で読み込み直さない理由。個別の読み込み直しの条件に加え、BOM未登録の製品の計画を除く。"""
    # BOM未登録の製品の部品構成は手で登録したもの。一括で読み込み直すとすべて消えてしまう
    if not BillOfMaterial.objects.filter(product_id=plan.product_id).exists():
        return apply_terms("製品のBOMマスターが登録されていないため、一括では読み込み直せません。")
    return reload_blocker(plan)


def _will_convert_to_expand(plan):
    return feature_settings.get_child_plan_mode() == "expand" and can_convert_to_expand(plan)


def reload_plan_materials(plan, keep_supply_method=False):
    """
    計画の所要部品をBOMマスターの構成でコピーし直し、子計画も追従させる。実行できるかは呼び出し側で確認する。
    keep_supply_method は、構成に残る中間品の手配方法(在庫を使う等)を引き継ぐ。
    """
    if _will_convert_to_expand(plan):
        # 設定を変えたときの一括変換を通らずに残った計画は、ここで展開する構成に切り替える
        convert_to_expand(plan)
        return
    previous_required = material_required_quantities(plan)
    decided = {}
    if keep_supply_method:
        decided = dict(plan.materials.exclude(supply_method="").values_list("material_id", "supply_method"))
    snapshot_plan_materials(plan)
    for code, method in decided.items():
        plan.materials.filter(material_id=code).update(supply_method=method)
    trim_child_plans(plan, previous_required)
    auto_arrange_intermediates(plan)


def _round(quantity):
    # ProductionPlanMaterial.quantity_per_unit の桁数(小数3桁)に合わせて比べる
    return Decimal(quantity).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)


def _bom_quantities(product_id, expand, cache):
    """読み込み直した場合の {部品コード: 1個あたり所要数量}。"""
    key = (product_id, expand)
    if key not in cache:
        if expand:
            quantities = expanded_bom_quantities(product_id)
        else:
            quantities = dict(
                BillOfMaterial.objects.filter(product_id=product_id).values_list("material_id", "quantity")
            )
        cache[key] = {code: _round(quantity) for code, quantity in quantities.items()}
    return cache[key]


def _differences(plan, cache):
    """現在の所要部品とBOMマスターの構成の差 [(部品コード, 現在, 読み込み直し後)]。無い側は None。"""
    if not plan.product_id:
        return []
    current = {m.material_id: _round(m.quantity_per_unit) for m in plan.materials.all()}
    expected = _bom_quantities(plan.product_id, plan.expand_intermediates or _will_convert_to_expand(plan), cache)
    return [
        (code, current.get(code), expected.get(code))
        for code in sorted(current.keys() | expected.keys())
        if current.get(code) != expected.get(code)
    ]


def _unstarted_plans():
    return ProductionPlan.objects.filter(status=ProductionPlan.Status.PENDING, merged_into__isnull=True)


def find_outdated_plans():
    """
    所要部品がBOMマスターと異なる未着手の計画を返す。
    [{"plan", "differences": [{"material_code", "material_name", "current", "expected"}], "blocker"}]
    """
    cache = {}
    outdated = []
    plans = (
        _unstarted_plans()
        .select_related("parent_plan")
        .prefetch_related("materials")
        .order_by("planned_start_datetime", "pk")
    )
    for plan in plans:
        differences = _differences(plan, cache)
        if differences:
            outdated.append((plan, differences))
    codes = {code for _, differences in outdated for code, _, _ in differences}
    names = dict(Item.objects.filter(code__in=codes).values_list("code", "name"))
    return [
        {
            "plan": plan,
            "differences": [
                {"material_code": code, "material_name": names.get(code, ""), "current": current, "expected": expected}
                for code, current, expected in differences
            ],
            "blocker": _bulk_blocker(plan),
        }
        for plan, differences in outdated
    ]


def _depth(plan):
    depth, seen = 0, {plan.pk}
    while plan.parent_plan_id and plan.parent_plan_id not in seen:
        plan = plan.parent_plan
        seen.add(plan.pk)
        depth += 1
    return depth


def bulk_reload_plan_materials(plans):
    """
    計画ごとに部品構成を読み込み直し、結果 [{"id", "plan_name", "success", "message"}] を返す。
    親の読み込み直しは子計画を中止・減数するため、親から順に処理し、直前の状態で対象かを判定し直す。
    1件の失敗は他の計画に影響しない。
    """
    results = []
    for target in sorted(plans, key=_depth):
        try:
            with transaction.atomic():
                plan = _unstarted_plans().select_for_update().filter(pk=target.pk).first()
                if plan is None:
                    success, message = False, "未着手ではなくなったため、変更していません。"
                elif blocker := _bulk_blocker(plan):
                    success, message = False, blocker
                elif not _differences(plan, {}):
                    success, message = False, "BOMマスターとの差異がないため、変更していません。"
                else:
                    reload_plan_materials(plan, keep_supply_method=True)
                    success, message = True, "読み込み直しました。"
        except Exception:
            logger.exception("部品構成の読み込み直しに失敗しました(生産計画 %s)", target.pk)
            success, message = False, "読み込み直しに失敗しました。"
        results.append({"id": str(target.pk), "plan_name": target.plan_name, "success": success, "message": message})
    return results
