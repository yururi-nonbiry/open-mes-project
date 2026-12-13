from datetime import timedelta

from django.urls import reverse
from django.utils import timezone
from rest_framework import status

from ..models import MaterialAllocation, ProductionPlan
from .test_helpers import ProductionAPITestBase


class DeadlineAllocationTests(ProductionAPITestBase):
    """PP-DEADLINE-* : 納期の期間を指定した、納期順の引当(POST plans/deadline-allocation/)。"""

    def setUp(self):
        super().setUp()
        self.url = reverse("production_api:production-plan-deadline-allocation")
        self.now = timezone.now()
        # 納期はA(1日後) < B(2日後) < C(3日後)。所要は数量と同じ
        self.plan_a = self._plan("A", 30, 1)
        self.plan_b = self._plan("B", 50, 2)
        self.plan_c = self._plan("C", 20, 3)

    def _plan(self, name, quantity, days):
        plan = self.create_plan(
            plan_name=name, planned_quantity=quantity, planned_end_datetime=self.now + timedelta(days=days)
        )
        self.create_plan_material(plan, self.material_item1)
        return plan

    def _post(self, days_to=10, days_from=0, **extra):
        data = {
            "date_from": str((self.now + timedelta(days=days_from)).date()),
            "date_to": str((self.now + timedelta(days=days_to)).date()),
            **extra,
        }
        return self.client.post(self.url, data, format="json")

    def _allocated(self, plan):
        return sum(a.allocated_quantity for a in MaterialAllocation.objects.filter(production_plan=plan))

    def test_pp_deadline_01_dry_run_changes_nothing(self):
        self.create_inventory(quantity=100)
        response = self._post()
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        body = response.json()
        self.assertTrue(body["dry_run"])
        self.assertEqual([r["plan_name"] for r in body["results"]], ["A", "B", "C"])
        self.assertEqual({r["status"] for r in body["results"]}, {"success"})
        self.assertFalse(MaterialAllocation.objects.exists())

    def test_pp_deadline_02_allocates_in_deadline_order_only_when_covered(self):
        # A(30)→B(50)は在庫60では賄えずスキップ→在庫を残してC(20)に回る
        self.create_inventory(quantity=60)
        body = self._post(dry_run=False).json()
        # 在庫が足りないB は結果に出ず、件数だけ返る
        self.assertEqual([(r["plan_name"], r["status"]) for r in body["results"]], [("A", "success"), ("C", "success")])
        self.assertEqual(body["skipped_count"], 1)
        self.assertEqual((self._allocated(self.plan_a), self._allocated(self.plan_b), self._allocated(self.plan_c)), (30, 0, 20))

    def test_pp_deadline_03_preview_matches_apply(self):
        self.create_inventory(quantity=60)
        preview = [(r["plan_name"], r["status"]) for r in self._post().json()["results"]]
        applied = [(r["plan_name"], r["status"]) for r in self._post(dry_run=False).json()["results"]]
        self.assertEqual(preview, applied)

    def test_pp_deadline_04_period_filters_plans(self):
        self.create_inventory(quantity=100)
        results = self._post(days_from=2, days_to=2, dry_run=False).json()["results"]
        self.assertEqual([r["plan_name"] for r in results], ["B"])
        self.assertEqual(self._allocated(self.plan_a), 0)

    def test_pp_deadline_05_merge_same_product(self):
        self.create_inventory(quantity=100)
        results = self._post(merge=True, dry_run=False).json()["results"]
        self.assertEqual(len(results), 1)
        self.assertEqual(results[0]["merged_from"], ["A", "B", "C"])
        merged = ProductionPlan.objects.get(pk=results[0]["plan_id"])
        self.assertEqual(self._allocated(merged), 100)
        self.assertEqual(ProductionPlan.objects.filter(status="MERGED").count(), 3)

    def test_pp_deadline_06_merge_dry_run_leaves_no_merged_plan(self):
        self.create_inventory(quantity=100)
        self._post(merge=True)
        self.assertEqual(ProductionPlan.objects.count(), 3)
        self.assertEqual(ProductionPlan.objects.filter(status="PENDING").count(), 3)

    def test_pp_deadline_07_merge_falls_back_to_individual_plans(self):
        # 3件まとめた100には足りないが、A(30)とC(20)は個別に賄える
        self.create_inventory(quantity=60)
        results = self._post(merge=True, dry_run=False).json()["results"]
        self.assertEqual([r["plan_name"] for r in results], ["A", "C"])
        self.assertEqual(ProductionPlan.objects.filter(status="MERGED").count(), 0)

    def test_pp_deadline_08_invalid_input_rejected(self):
        for data in ({}, {"date_from": "2026-01-02", "date_to": "2026-01-01"}, {"date_from": "x", "date_to": "y"}):
            self.assertEqual(self.client.post(self.url, data, format="json").status_code, 400)
        self.assertEqual(self._post(dry_run="yes").status_code, 400)

    def test_pp_deadline_09_search_filters_limit_targets(self):
        self.create_inventory(quantity=100)
        body = self._post(dry_run=False, filters={"plan_name": "B"}).json()
        self.assertEqual([r["plan_name"] for r in body["results"]], ["B"])
        self.assertEqual((self._allocated(self.plan_a), self._allocated(self.plan_b)), (0, 50))

    def test_pp_deadline_10_only_checked_plans_are_allocated(self):
        self.create_inventory(quantity=100)
        preview = self._post().json()["results"]
        self.assertEqual([r["source_plan_ids"] for r in preview], [[str(self.plan_a.id)], [str(self.plan_b.id)], [str(self.plan_c.id)]])
        self._post(dry_run=False, plan_ids=[str(self.plan_a.id), str(self.plan_c.id)])
        self.assertEqual((self._allocated(self.plan_a), self._allocated(self.plan_b), self._allocated(self.plan_c)), (30, 0, 20))

    def test_pp_deadline_11_checked_merged_group_uses_source_plans(self):
        self.create_inventory(quantity=100)
        preview = self._post(merge=True).json()["results"]
        self.assertEqual(sorted(preview[0]["source_plan_ids"]), sorted(str(p.id) for p in (self.plan_a, self.plan_b, self.plan_c)))
        results = self._post(merge=True, dry_run=False, plan_ids=preview[0]["source_plan_ids"]).json()["results"]
        self.assertEqual(results[0]["merged_from"], ["A", "B", "C"])
