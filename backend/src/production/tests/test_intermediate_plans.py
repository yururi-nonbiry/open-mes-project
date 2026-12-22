from datetime import timedelta

from django.urls import reverse
from django.utils import timezone
from rest_framework import status

from master.calendar import WorkCalendar
from base import feature_settings
from inventory.models import Inventory
from master.models import BillOfMaterial, Item

from ..models import ProductionPlan, ProductionPlanMaterial
from .test_helpers import ProductionAPITestBase


class IntermediatePlanBase(ProductionAPITestBase):
    """
    PP-INT-* : 中間品の子計画の自動作成と手配方法の選択。

    構成: PROD-001 ← INT-001 ×2, MAT-001 ×1 / INT-001 ← MAT-002 ×3
    """

    def setUp(self):
        super().setUp()
        self.intermediate = Item.objects.create(
            code="INT-001", name="Intermediate 1", item_type="intermediate", lead_time_days=2
        )
        BillOfMaterial.objects.create(product=self.product_item, material=self.intermediate, quantity=2)
        BillOfMaterial.objects.create(product=self.product_item, material=self.material_item1, quantity=1)
        BillOfMaterial.objects.create(product=self.intermediate, material=self.material_item2, quantity=3)
        self.start = timezone.now() + timedelta(days=10)

    def _plan(self, **kwargs):
        kwargs.setdefault("planned_start_datetime", self.start)
        kwargs.setdefault("planned_end_datetime", kwargs["planned_start_datetime"] + timedelta(hours=8))
        return self.create_plan(**kwargs)

    def _stock(self, quantity):
        return self.create_inventory(part_number=self.intermediate.code, quantity=quantity)

    def _requirements(self, plan):
        url = reverse("production_api:production-plan-intermediate-requirements", args=[plan.id])
        response = self.client.get(url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return {row["material_code"]: row for row in response.data}

    def _arrange(self, plan, decisions):
        url = reverse("production_api:production-plan-arrange-intermediates", args=[plan.id])
        return self.client.post(url, {"decisions": decisions}, format="json")

    def _plan_material(self, plan):
        return ProductionPlanMaterial.objects.get(production_plan=plan, material=self.intermediate)



class IntermediatePlanTests(IntermediatePlanBase):
    def test_pp_int_01_child_plan_created_for_shortage(self):
        """在庫がなければ、中間品の所要数(10×2)を作る子計画が親の開始までに終わるよう作られる。"""
        plan = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=plan)
        self.assertEqual(child.product_id, self.intermediate.code)
        self.assertEqual(child.planned_quantity, 20)
        self.assertEqual(child.status, "PENDING")
        self.assertEqual(child.planned_end_datetime, plan.planned_start_datetime)
        # リードタイムは稼働日数(土日・休日をまたぐと暦日とは一致しない)
        self.assertEqual(
            child.planned_start_datetime, WorkCalendar().subtract_workdays(plan.planned_start_datetime, 2)
        )
        self.assertEqual(
            list(child.materials.values_list("material_id", "required_quantity")), [(self.material_item2.code, 60)]
        )
        self.assertEqual(self._plan_material(plan).supply_method, "CHILD_PLAN")
        self.assertEqual(self._requirements(plan)[self.intermediate.code]["status"], "COVERED")

    def test_pp_int_02_child_plan_only_for_the_shortfall(self):
        self._stock(15)
        plan = self._plan(planned_quantity=10)
        self.assertEqual(ProductionPlan.objects.get(parent_plan=plan).planned_quantity, 5)

    def test_pp_int_03_surplus_stock_requires_decision(self):
        """在庫で足りる場合は子計画を作らず、子計画か在庫かの選択待ちになる。"""
        self._stock(30)
        plan = self._plan(planned_quantity=10)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())
        row = self._requirements(plan)[self.intermediate.code]
        self.assertEqual(row["status"], "DECISION_REQUIRED")
        self.assertEqual(row["projected_available_quantity"], 30)
        self.assertEqual(row["uncovered_quantity"], 20)
        response = self.client.get(reverse("production_api:production-plan-detail", args=[plan.id]))
        self.assertEqual(response.data["pending_intermediate_count"], 1)

    def test_pp_int_04_decide_to_use_stock(self):
        self._stock(30)
        plan = self._plan(planned_quantity=10)
        response = self._arrange(plan, [{"material_code": self.intermediate.code, "method": "STOCK"}])
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["data"]["created_plans"], [])
        self.assertEqual(response.data["data"]["requirements"][0]["status"], "COVERED")
        self.assertEqual(self._plan_material(plan).supply_method, "STOCK")
        response = self.client.get(reverse("production_api:production-plan-detail", args=[plan.id]))
        self.assertEqual(response.data["pending_intermediate_count"], 0)

    def test_pp_int_05_decide_to_create_child_plan(self):
        """子計画を選んだ場合、数量省略時はまだ賄えていない数量(20)で作る。"""
        self._stock(30)
        plan = self._plan(planned_quantity=10)
        response = self._arrange(plan, [{"material_code": self.intermediate.code, "method": "CHILD_PLAN"}])
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["data"]["created_plans"][0]["planned_quantity"], 20)
        self.assertEqual(response.data["data"]["created_plans"][0]["parent_plan"], plan.id)
        row = response.data["data"]["requirements"][0]
        self.assertEqual((row["status"], row["child_planned_quantity"]), ("COVERED", 20))

        response = self._arrange(
            plan, [{"material_code": self.intermediate.code, "method": "CHILD_PLAN", "quantity": 4}]
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, "数量を指定すれば追加で作れる")
        self.assertEqual(ProductionPlan.objects.filter(parent_plan=plan).count(), 2)

    def test_pp_int_06_stock_rejected_when_short(self):
        inventory = self._stock(30)
        plan = self._plan(planned_quantity=10)
        inventory.quantity = 5
        inventory.save()
        self.assertEqual(self._requirements(plan)[self.intermediate.code]["shortage_quantity"], 15)
        response = self._arrange(plan, [{"material_code": self.intermediate.code, "method": "STOCK"}])
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_pp_int_07_earlier_plans_demand_reduces_projection(self):
        """先に始まる計画の未引当の所要数は、在庫の見込みから差し引かれる。"""
        self._stock(30)
        self._plan(plan_name="Earlier", planned_quantity=10)
        later = self._plan(plan_name="Later", planned_quantity=10, planned_start_datetime=self.start + timedelta(days=1))
        self.assertEqual(ProductionPlan.objects.get(parent_plan=later).planned_quantity, 10)

    def test_pp_int_08_other_production_counts_as_supply(self):
        """親の開始までに終わる他の生産予定(子計画以外)も見込みに数える。"""
        self.create_plan(
            plan_name="Standalone INT",
            product_code=self.intermediate.code,
            planned_quantity=20,
            planned_start_datetime=self.start - timedelta(days=3),
            planned_end_datetime=self.start - timedelta(days=1),
        )
        plan = self._plan(planned_quantity=10)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())
        self.assertEqual(self._requirements(plan)[self.intermediate.code]["status"], "DECISION_REQUIRED")

    def test_pp_int_09_multi_level_grandchild_plan(self):
        """中間品の子計画が使う中間品も不足していれば、孫計画が作られる。"""
        sub = Item.objects.create(code="INT-002", name="Intermediate 2", item_type="intermediate")
        BillOfMaterial.objects.create(product=self.intermediate, material=sub, quantity=1)
        plan = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=plan)
        grandchild = ProductionPlan.objects.get(parent_plan=child)
        self.assertEqual((grandchild.product_id, grandchild.planned_quantity), (sub.code, 20))
        self.assertEqual(grandchild.planned_end_datetime, child.planned_start_datetime)

    def test_pp_int_10_quantity_increase_adds_child_plan(self):
        self._stock(30)
        plan = self._plan(planned_quantity=10)
        response = self.client.patch(
            reverse("production_api:production-plan-detail", args=[plan.id]), {"planned_quantity": 20}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(ProductionPlan.objects.get(parent_plan=plan).planned_quantity, 10)

    def test_pp_int_11_adding_intermediate_to_plan_materials(self):
        """計画の部品構成に中間品を追加して不足した場合も子計画が作られる。"""
        other = Item.objects.create(code="INT-003", name="Intermediate 3", item_type="intermediate")
        plan = self._plan(planned_quantity=10)
        response = self.client.post(
            reverse("production_api:plan-material-list"),
            {"production_plan": str(plan.id), "material_code": other.code, "quantity_per_unit": "1"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertTrue(ProductionPlan.objects.filter(parent_plan=plan, product_id=other.code).exists())

    def test_pp_int_12_invalid_decisions_rejected(self):
        self._stock(30)
        plan = self._plan(planned_quantity=10)
        code = self.intermediate.code
        for decisions in (
            [],
            [{"material_code": self.material_item1.code, "method": "STOCK"}],
            [{"material_code": code, "method": "XXX"}],
            [{"material_code": code, "method": "CHILD_PLAN", "quantity": 0}],
            [{"material_code": code, "method": "CHILD_PLAN", "quantity": "abc"}],
        ):
            response = self._arrange(plan, decisions)
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, decisions)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())

        plan.status = "COMPLETED"
        plan.save()
        response = self._arrange(plan, [{"material_code": code, "method": "STOCK"}])
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def _patch_plan(self, plan, data):
        response = self.client.patch(reverse("production_api:production-plan-detail", args=[plan.id]), data, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_pp_int_13_quantity_decrease_trims_child_plan(self):
        """親の数量を減らすと、所要数の減った分だけ子計画(とその所要部品)も減る。"""
        plan = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=plan)
        self._patch_plan(plan, {"planned_quantity": 6})
        child.refresh_from_db()
        self.assertEqual((child.planned_quantity, child.status), (12, "PENDING"))
        self.assertEqual(child.materials.get().required_quantity, 36)

    def test_pp_int_14_quantity_decrease_cancels_unneeded_child_plan(self):
        """在庫で足りるようになれば子計画は中止され、手配方法の選び直し待ちになる。"""
        self._stock(15)
        plan = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=plan)
        self.assertEqual(child.planned_quantity, 5)
        self._patch_plan(plan, {"planned_quantity": 8})
        child.refresh_from_db()
        self.assertEqual(child.planned_quantity, 1)
        self._patch_plan(plan, {"planned_quantity": 5})
        child.refresh_from_db()
        self.assertEqual(child.status, "CANCELLED")
        self.assertEqual(self._plan_material(plan).supply_method, "")
        self.assertEqual(self._requirements(plan)[self.intermediate.code]["status"], "DECISION_REQUIRED")

    def test_pp_int_15_cancel_parent_cancels_pending_child_plans(self):
        """親を中止すると未着手・保留の子計画(孫計画も)は中止され、着手済みの子計画は残る。"""
        sub = Item.objects.create(code="INT-002", name="Intermediate 2", item_type="intermediate")
        BillOfMaterial.objects.create(product=self.intermediate, material=sub, quantity=1)
        plan = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=plan)
        grandchild = ProductionPlan.objects.get(parent_plan=child)
        started = self._arrange(
            plan, [{"material_code": self.intermediate.code, "method": "CHILD_PLAN", "quantity": 3}]
        ).data["data"]["created_plans"][0]
        started = ProductionPlan.objects.get(pk=started["id"])
        started.status = "IN_PROGRESS"
        started.save()

        plan.status = "CANCELLED"
        plan.save()
        for p, expected in ((child, "CANCELLED"), (grandchild, "CANCELLED"), (started, "IN_PROGRESS")):
            p.refresh_from_db()
            self.assertEqual(p.status, expected, p.plan_name)

    def test_pp_int_16_removing_intermediate_cancels_child_plan(self):
        plan = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=plan)
        response = self.client.delete(
            reverse("production_api:plan-material-detail", args=[self._plan_material(plan).id])
        )
        self.assertEqual(response.status_code, status.HTTP_204_NO_CONTENT)
        child.refresh_from_db()
        self.assertEqual(child.status, "CANCELLED")

    def test_pp_int_17_other_plans_child_plan_is_dedicated(self):
        """
        他の計画の所要数のうち、その計画の子計画で賄う分は見込みから差し引かない
        (子計画の生産予定も見込みに数えない)。
        """
        earlier = self._plan(plan_name="Earlier", planned_quantity=10)
        earlier_child = ProductionPlan.objects.get(parent_plan=earlier)
        # 子計画の終了が後ろにずれても、Earlier の所要数はその子計画で賄う予定のまま
        earlier_child.planned_end_datetime = self.start + timedelta(days=2)
        earlier_child.save()
        self._stock(20)
        later = self._plan(plan_name="Later", planned_quantity=10, planned_start_datetime=self.start + timedelta(days=1))
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=later).exists())
        self.assertEqual(self._requirements(later)[self.intermediate.code]["projected_available_quantity"], 20)

    def test_pp_int_18_surplus_of_other_child_plan_counts_as_supply(self):
        """他の計画の子計画のうち、その計画の所要数を超える分は見込みに数える。"""
        earlier = self._plan(plan_name="Earlier", planned_quantity=10)
        self._arrange(earlier, [{"material_code": self.intermediate.code, "method": "CHILD_PLAN", "quantity": 5}])
        later = self._plan(plan_name="Later", planned_quantity=10, planned_start_datetime=self.start + timedelta(days=1))
        self.assertEqual(self._requirements(later)[self.intermediate.code]["projected_available_quantity"], 5)
        self.assertEqual(ProductionPlan.objects.get(parent_plan=later).planned_quantity, 15)


class IntermediatePlanMergeTests(IntermediatePlanBase):
    """PP-INT-MERGE-* : 子計画のある計画の統合(子計画は中止し、統合計画で合算した数量から作り直す)。"""

    def _two_plans(self):
        a = self._plan(plan_name="A", planned_quantity=10)
        b = self._plan(plan_name="B", planned_quantity=5)
        return a, b

    def _merge(self, *plans):
        return self.client.post(
            reverse("production_api:production-plan-merge-plans"),
            {"plan_ids": [str(p.id) for p in plans]},
            format="json",
        )

    def _merged(self, a, b):
        response = self._merge(a, b)
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.content)
        return ProductionPlan.objects.get(pk=response.json()["data"]["id"])

    def test_pp_int_merge_01_children_rebuilt_for_merged_plan(self):
        a, b = self._two_plans()
        merged = self._merged(a, b)
        # 元の計画の子計画は中止され、統合計画の子計画は (10+5)×2 = 30
        for plan in (a, b):
            self.assertEqual(ProductionPlan.objects.get(parent_plan=plan).status, "CANCELLED")
        child = ProductionPlan.objects.get(parent_plan=merged, status="PENDING")
        self.assertEqual(child.planned_quantity, 30)
        self.assertEqual(self._plan_material(merged).supply_method, "CHILD_PLAN")

    def test_pp_int_merge_02_started_child_blocks_merge(self):
        a, b = self._two_plans()
        ProductionPlan.objects.filter(parent_plan=a).update(status="IN_PROGRESS")
        self.assertEqual(self._merge(a, b).status_code, status.HTTP_400_BAD_REQUEST)

    def test_pp_int_merge_03_allocated_child_blocks_merge(self):
        a, b = self._two_plans()
        child = ProductionPlan.objects.get(parent_plan=a)
        self.create_material_allocation(production_plan=child)
        self.assertEqual(self._merge(a, b).status_code, status.HTTP_400_BAD_REQUEST)

    def test_pp_int_merge_04_unmerge_rebuilds_original_children(self):
        a, b = self._two_plans()
        merged = self._merged(a, b)
        response = self.client.post(reverse("production_api:production-plan-unmerge", args=[merged.id]))
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        for plan, quantity in ((a, 20), (b, 10)):
            plan.refresh_from_db()
            self.assertEqual(plan.status, "PENDING")
            self.assertEqual(ProductionPlan.objects.get(parent_plan=plan, status="PENDING").planned_quantity, quantity)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=merged, status="PENDING").exists())


class ExpandIntermediatesTests(IntermediatePlanBase):
    """PP-EXP-* : 中間品を材料まで展開し、子計画を作らずに完成品の計画で引当・進捗を行う。"""

    def setUp(self):
        super().setUp()
        feature_settings.set_child_plan_mode("per_plan")  # 計画ごとに選ぶ設定(既定は子計画を作る)

    def _expanded_plan(self, **kwargs):
        kwargs.setdefault("planned_quantity", 10)
        return self._plan(expand_intermediates=True, **kwargs)

    def _allocate(self, plan, code, quantity):
        url = reverse("production_api:production-plan-allocate-materials", args=[plan.id])
        allocations = [{"part_number": code, "warehouse": "WH-A", "quantity_to_allocate": quantity}]
        return self.client.post(url, {"allocations": allocations}, format="json")

    def test_pp_exp_01_materials_expanded_without_child_plan(self):
        """中間品(×2)は材料(3個/中間品)に展開され、子計画は作られない。"""
        plan = self._expanded_plan()
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())
        rows = {m.material_id: (m.quantity_per_unit, m.required_quantity) for m in plan.materials.all()}
        self.assertEqual(
            rows,
            {self.material_item1.code: (1, 10), self.material_item2.code: (6, 60)},
        )
        self.assertFalse(plan.materials.filter(material_id=self.intermediate.code).exists())

    def test_pp_exp_02_same_material_via_multiple_paths_is_summed(self):
        """中間品の下と製品の直下に同じ材料があれば合算する。"""
        BillOfMaterial.objects.create(product=self.product_item, material=self.material_item2, quantity=1)
        plan = self._expanded_plan()
        self.assertEqual(plan.materials.get(material_id=self.material_item2.code).required_quantity, 70)

    def test_pp_exp_03_intermediate_without_bom_stays_as_part(self):
        """BOMを持たない中間品は展開できないため、そのまま部品として残る。"""
        BillOfMaterial.objects.filter(product=self.intermediate).delete()
        plan = self._expanded_plan()
        self.assertEqual(plan.materials.get(material_id=self.intermediate.code).required_quantity, 20)

    def test_pp_exp_04_allocate_materials_on_the_finished_product_plan(self):
        """材料を完成品の計画で引き当てられる。"""
        stock = self.create_inventory(part_number=self.material_item2.code, quantity=100)
        plan = self._expanded_plan()
        response = self._allocate(plan, self.material_item2.code, 60)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        stock.refresh_from_db()
        self.assertEqual(stock.reserved, 60)

    def test_pp_exp_05_progress_and_completion_on_the_finished_product_plan(self):
        """作業進捗の開始・完了を完成品の計画だけで行え、完成品の在庫が計上される。"""
        plan = self._expanded_plan()
        url = reverse("production_api:production-plan-update-progress", args=[plan.id])
        response = self.client.post(url, {"status": "IN_PROGRESS"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        response = self.client.post(url, {"status": "COMPLETED", "good_quantity": 10}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        stock = Inventory.objects.get(part_number_rel_id=self.product_item.code)
        self.assertEqual(stock.quantity, 10)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())

    def test_pp_exp_06_arrange_intermediates_rejected(self):
        plan = self._expanded_plan()
        response = self._arrange(plan, [{"material_code": self.intermediate.code, "method": "CHILD_PLAN"}])
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())

    def test_pp_exp_07_quantity_change_recalculates_without_child_plan(self):
        plan = self._expanded_plan()
        url = reverse("production_api:production-plan-detail", args=[plan.id])
        response = self.client.patch(url, {"planned_quantity": 20}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        self.assertEqual(plan.materials.get(material_id=self.material_item2.code).required_quantity, 120)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())

    def test_pp_exp_08_switch_flag_rebuilds_materials(self):
        """展開の有無を切り替えると所要部品が作り直される(切替前は子計画あり)。"""
        plan = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=plan)
        url = reverse("production_api:production-plan-detail", args=[plan.id])
        # 未着手でも子計画が残っている間は切り替えられない
        response = self.client.patch(url, {"expand_intermediates": True}, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        child.status = ProductionPlan.Status.CANCELLED
        child.save()
        response = self.client.patch(url, {"expand_intermediates": True}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        self.assertFalse(plan.materials.filter(material_id=self.intermediate.code).exists())
        self.assertEqual(plan.materials.get(material_id=self.material_item2.code).required_quantity, 60)

    def test_pp_exp_09_switch_rejected_with_allocation(self):
        self.create_inventory(part_number=self.material_item2.code, quantity=100)
        plan = self._expanded_plan()
        self.assertEqual(self._allocate(plan, self.material_item2.code, 10).status_code, status.HTTP_200_OK)
        url = reverse("production_api:production-plan-detail", args=[plan.id])
        response = self.client.patch(url, {"expand_intermediates": False}, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_pp_exp_10_default_off_keeps_child_plan_behavior(self):
        plan = self._plan(planned_quantity=10)
        self.assertFalse(plan.expand_intermediates)
        self.assertTrue(ProductionPlan.objects.filter(parent_plan=plan).exists())

    def test_pp_exp_11_merge_groups_separate_expanded_plans(self):
        """展開する計画としない計画は、同じ品番・用途でも統合の対象グループを分ける。"""
        from ..services.merge import find_merge_groups

        a = self._expanded_plan(plan_name="A")
        b = self._plan(plan_name="B", planned_quantity=10)
        self.assertEqual(find_merge_groups([a, b]), [])
        c = self._expanded_plan(plan_name="C")
        self.assertEqual(len(find_merge_groups([a, b, c])), 1)

    def test_pp_exp_12_mode_create_ignores_flag(self):
        """設定が「子計画を作る」のときは、計画の指定にかかわらず子計画を作る。"""
        feature_settings.set_child_plan_mode("create")
        plan = self._expanded_plan()
        self.assertFalse(plan.expand_intermediates)
        self.assertTrue(ProductionPlan.objects.filter(parent_plan=plan).exists())

    def test_pp_exp_13_mode_expand_applies_to_every_new_plan(self):
        """設定が「子計画を作らない」のときは、指定がなくても展開する。"""
        feature_settings.set_child_plan_mode("expand")
        plan = self._plan(planned_quantity=10)
        self.assertTrue(plan.expand_intermediates)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exists())
        self.assertEqual(plan.materials.get(material_id=self.material_item2.code).required_quantity, 60)

    def test_pp_exp_14_per_plan_default_creates_child_plans(self):
        plan = self._plan(planned_quantity=10)
        self.assertFalse(plan.expand_intermediates)
        self.assertTrue(ProductionPlan.objects.filter(parent_plan=plan).exists())

    def test_pp_exp_15_flag_change_rejected_unless_per_plan(self):
        plan = self._plan(planned_quantity=10)
        feature_settings.set_child_plan_mode("expand")
        url = reverse("production_api:production-plan-detail", args=[plan.id])
        response = self.client.patch(url, {"expand_intermediates": True}, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_pp_exp_16_mode_change_keeps_existing_plans(self):
        plan = self._expanded_plan()
        feature_settings.set_child_plan_mode("create")
        plan.refresh_from_db()
        self.assertTrue(plan.expand_intermediates)
        self.assertFalse(plan.materials.filter(material_id=self.intermediate.code).exists())

    def _switch_to_expand_via_api(self):
        self.user.is_staff = True
        self.user.is_superuser = True
        self.user.save()
        response = self.client.put("/api/base/child-plan-mode/", {"mode": "expand"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        return response

    def test_pp_exp_17_switch_to_expand_converts_unstarted_plans(self):
        """「子計画を作らない」に変えると、未着手の既存計画は子計画が中止され、材料まで展開される。"""
        feature_settings.set_child_plan_mode("create")
        plan = self._plan(planned_quantity=10)
        self.assertTrue(ProductionPlan.objects.filter(parent_plan=plan, status="PENDING").exists())
        response = self._switch_to_expand_via_api()
        self.assertEqual(response.data["converted_plan_count"], 1)
        plan.refresh_from_db()
        self.assertTrue(plan.expand_intermediates)
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan).exclude(status="CANCELLED").exists())
        self.assertFalse(plan.materials.filter(material_id=self.intermediate.code).exists())
        self.assertEqual(plan.materials.get(material_id=self.material_item2.code).required_quantity, 60)

    def test_pp_exp_18_switch_to_expand_skips_plans_in_progress_or_allocated(self):
        """着手済みの計画・引当済みの計画・進行中の子計画がある計画は変えない。"""
        feature_settings.set_child_plan_mode("create")
        started = self._plan(planned_quantity=10, plan_name="started")
        ProductionPlan.objects.filter(pk=started.pk).update(status="IN_PROGRESS")
        busy_parent = self._plan(planned_quantity=10, plan_name="busy")
        ProductionPlan.objects.filter(parent_plan=busy_parent).update(status="IN_PROGRESS")
        allocated = self._plan(planned_quantity=10, plan_name="allocated")
        self.create_inventory(part_number=self.material_item1.code, quantity=100)
        self.assertEqual(self._allocate(allocated, self.material_item1.code, 5).status_code, status.HTTP_200_OK)
        response = self._switch_to_expand_via_api()
        self.assertEqual(response.data["converted_plan_count"], 0)
        for plan in (started, busy_parent, allocated):
            plan.refresh_from_db()
            self.assertFalse(plan.expand_intermediates)

    def _reset(self, plan):
        url = reverse("production_api:production-plan-reset-materials", args=[plan.id])
        return self.client.post(url, {}, format="json")

    def test_pp_exp_17_reset_expands_leftover_plan_in_expand_mode(self):
        """設定が「子計画を作らない」なら、展開されずに残った未着手の計画も読み込み直しで展開する。"""
        plan = self._plan(planned_quantity=10)
        feature_settings.set_child_plan_mode("expand")  # 一括変換を通らずに残った計画
        response = self._reset(plan)
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        plan.refresh_from_db()
        self.assertTrue(plan.expand_intermediates)
        self.assertEqual(
            {m.material_id for m in plan.materials.all()}, {self.material_item1.code, self.material_item2.code}
        )
        self.assertFalse(ProductionPlan.objects.filter(parent_plan=plan, status="PENDING").exists())

    def test_pp_exp_18_reset_keeps_plan_with_started_child_plan(self):
        """着手済みの子計画がある計画は、読み込み直しても展開しない。"""
        plan = self._plan(planned_quantity=10)
        ProductionPlan.objects.filter(parent_plan=plan).update(status=ProductionPlan.Status.IN_PROGRESS)
        feature_settings.set_child_plan_mode("expand")
        self.assertEqual(self._reset(plan).status_code, status.HTTP_200_OK)
        plan.refresh_from_db()
        self.assertFalse(plan.expand_intermediates)
        self.assertTrue(plan.materials.filter(material_id=self.intermediate.code).exists())


class ChildPlanModeSettingTests(ProductionAPITestBase):
    """PP-EXP-SET-* : 管理画面の設定 (GET/PUT base/child-plan-mode/)。"""

    URL = "/api/base/child-plan-mode/"

    def test_pp_exp_set_01_default_is_create(self):
        response = self.client.get(self.URL)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, {"mode": "create"})

    def test_pp_exp_set_02_admin_can_change_and_invalid_rejected(self):
        self.user.is_staff = True
        self.user.is_superuser = True
        self.user.save()
        for mode in ("expand", "per_plan", "create"):
            response = self.client.put(self.URL, {"mode": mode}, format="json")
            self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
            self.assertEqual(self.client.get(self.URL).data, {"mode": mode})
        response = self.client.put(self.URL, {"mode": "bad"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_pp_exp_set_03_non_admin_cannot_change(self):
        response = self.client.put(self.URL, {"mode": "expand"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.get(self.URL).data, {"mode": "create"})
