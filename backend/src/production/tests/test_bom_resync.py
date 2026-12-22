from django.urls import reverse
from rest_framework import status

from base import feature_settings
from master.models import BillOfMaterial, Item

from ..models import ProductionPlan
from .test_helpers import User
from .test_intermediate_plans import IntermediatePlanBase


class BomResyncTests(IntermediatePlanBase):
    """
    PP-RESYNC-* : BOMマスターの変更を未着手の計画へまとめて反映する(管理者専用)。

    構成: PROD-001 ← INT-001 ×2, MAT-001 ×1 / INT-001 ← MAT-002 ×3
    """

    def setUp(self):
        super().setUp()
        self.admin = User.objects.create_user(custom_id="admin", password="password", username="admin", is_staff=True)
        self.client.force_authenticate(user=self.admin)

    def _differences(self):
        response = self.client.get(reverse("production_api:production-plan-bom-differences"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return {row["id"]: row for row in response.data}

    def _reload(self, *plans):
        url = reverse("production_api:production-plan-bulk-reset-materials")
        response = self.client.post(url, {"plan_ids": [str(p.id) for p in plans]}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return {row["id"]: row for row in response.data["results"]}

    def _required(self, plan):
        return dict(plan.materials.values_list("material_id", "required_quantity"))

    def _set_bom(self, product, material, quantity):
        BillOfMaterial.objects.update_or_create(product=product, material=material, defaults={"quantity": quantity})

    def test_pp_resync_01_only_changed_plans_are_listed(self):
        plan = self._plan(planned_quantity=10)
        self.assertEqual(self._differences(), {})

        self._set_bom(self.product_item, self.material_item1, 4)
        rows = self._differences()

        self.assertEqual(list(rows), [str(plan.id)])
        difference = rows[str(plan.id)]["differences"][0]
        # 画面はJSONの数値として表示する(文字列だと "4.000" になる)
        response = self.client.get(reverse("production_api:production-plan-bom-differences"))
        self.assertIsInstance(response.json()[0]["differences"][0]["expected"], float)
        self.assertEqual(
            (difference["material_code"], difference["current"], difference["expected"]), ("MAT-001", 1, 4)
        )
        self.assertIsNone(rows[str(plan.id)]["blocker"])

    def test_pp_resync_02_reload_selected_plans_only(self):
        selected = self._plan(planned_quantity=10)
        other = self._plan(planned_quantity=10)
        self._set_bom(self.product_item, self.material_item1, 4)

        self.assertTrue(self._reload(selected)[str(selected.id)]["success"])

        self.assertEqual(self._required(selected)["MAT-001"], 40)
        self.assertEqual(self._required(other)["MAT-001"], 10)
        self.assertEqual(list(self._differences()), [str(other.id)])

    def test_pp_resync_03_started_plans_are_not_targets(self):
        plan = self._plan(planned_quantity=10)
        ProductionPlan.objects.filter(pk=plan.pk).update(status="IN_PROGRESS")
        self._set_bom(self.product_item, self.material_item1, 4)

        self.assertNotIn(str(plan.id), self._differences())
        self.assertFalse(self._reload(plan)[str(plan.id)]["success"])
        self.assertEqual(self._required(plan)["MAT-001"], 10)

    def test_pp_resync_04_allocated_plan_is_blocked(self):
        plan = self._plan(planned_quantity=10)
        inventory = self.create_inventory(quantity=100)
        url = reverse("production_api:production-plan-allocate-materials", args=[plan.id])
        allocation = {
            "part_number": inventory.part_number,
            "warehouse": inventory.warehouse,
            "location": inventory.location,
            "quantity_to_allocate": 5,
        }
        response = self.client.post(url, {"allocations": [allocation]}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self._set_bom(self.product_item, self.material_item1, 4)

        self.assertIn("引当", self._differences()[str(plan.id)]["blocker"])
        self.assertFalse(self._reload(plan)[str(plan.id)]["success"])
        self.assertEqual(self._required(plan)["MAT-001"], 10)

    def test_pp_resync_05_parent_and_child_selected_together(self):
        """親を先に処理する。親から中間品がなくなって中止された子計画は変更しない。"""
        parent = self._plan(planned_quantity=10)
        child = ProductionPlan.objects.get(parent_plan=parent)
        BillOfMaterial.objects.filter(product=self.product_item, material=self.intermediate).delete()
        self._set_bom(self.intermediate, self.material_item2, 5)

        results = self._reload(child, parent)

        self.assertTrue(results[str(parent.id)]["success"])
        self.assertFalse(results[str(child.id)]["success"])
        child.refresh_from_db()
        self.assertEqual(child.status, "CANCELLED")

    def test_pp_resync_06_stock_decision_is_kept(self):
        self._stock(100)
        plan = self._plan(planned_quantity=10)
        self._arrange(plan, [{"material_code": self.intermediate.code, "method": "STOCK"}])
        self._set_bom(self.product_item, self.material_item1, 4)

        self._reload(plan)

        self.assertEqual(self._plan_material(plan).supply_method, "STOCK")

    def test_pp_resync_07_expanded_plan_follows_lower_level_bom(self):
        feature_settings.set_child_plan_mode("expand")
        plan = self._plan(planned_quantity=10)
        finer = Item.objects.create(code="MAT-003", name="Material 3", item_type="material")
        # 中間品の下の材料を変える。展開後の 0.5 × 0.333 = 0.1665 は保存時に小数3桁へ丸まる
        self._set_bom(self.product_item, self.intermediate, "0.5")
        self._set_bom(self.intermediate, finer, "0.333")

        self.assertIn(str(plan.id), self._differences())
        self._reload(plan)

        self.assertEqual(self._required(plan)["MAT-003"], 2)
        self.assertEqual(self._differences(), {})

    def test_pp_resync_08_non_admin_is_forbidden(self):
        plan = self._plan(planned_quantity=10)
        self._set_bom(self.product_item, self.material_item1, 4)
        self.client.force_authenticate(user=self.user)

        listing = self.client.get(reverse("production_api:production-plan-bom-differences"))
        url = reverse("production_api:production-plan-bulk-reset-materials")
        reload = self.client.post(url, {"plan_ids": [str(plan.id)]}, format="json")

        self.assertEqual((listing.status_code, reload.status_code), (403, 403))
        self.assertEqual(self._required(plan)["MAT-001"], 10)

    def test_pp_resync_09_product_without_bom_is_blocked(self):
        """BOM未登録の製品に手で登録した部品構成は、一括では消さない。"""
        product = Item.objects.create(code="PROD-002", name="Product 2", item_type="product")
        plan = self._plan(planned_quantity=10, product_code=product.code)
        self.create_plan_material(plan)

        self.assertIn("BOMマスターが登録されていない", self._differences()[str(plan.id)]["blocker"])
        self.assertFalse(self._reload(plan)[str(plan.id)]["success"])
        self.assertEqual(self._required(plan), {"MAT-001": 10})
