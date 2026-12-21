from django.urls import reverse
from rest_framework import status

from ..models import Item
from .test_helpers import MasterAPITestBase


class ItemCrudTests(MasterAPITestBase):
    """MST-ITEM-* : ItemViewSet CRUD。"""

    def setUp(self):
        super().setUp()
        self.list_url = reverse("master_api:item-list")
        self.item = self.create_item(item_type="product", provision_type="paid")

    def _detail_url(self, item_id):
        return reverse("master_api:item-detail", args=[item_id])

    def test_mst_item_01_list_returns_display_names(self):
        response = self.client.get(self.list_url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("data", response.data)
        row = response.data["data"][0]
        self.assertEqual(row["item_type"], "Product")
        self.assertEqual(row["provision_type"], "有償支給")

    def test_mst_item_02_create_success(self):
        payload = {"name": "新品目", "code": "ITEM-NEW", "item_type": "material"}
        response = self.client.post(self.list_url, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertTrue(Item.objects.filter(code="ITEM-NEW").exists())

    def test_mst_item_03_duplicate_code_rejected(self):
        payload = {"name": "別名", "code": self.item.code, "item_type": "material"}
        response = self.client.post(self.list_url, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("code", response.data["errors"])

    def test_mst_item_04_duplicate_name_allowed(self):
        payload = {"name": self.item.name, "code": "ITEM-OTHER", "item_type": "material"}
        response = self.client.post(self.list_url, payload, format="json")
        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        self.assertEqual(Item.objects.filter(name=self.item.name).count(), 2)

    def test_mst_item_05_update_code_is_read_only(self):
        response = self.client.patch(self._detail_url(self.item.id), {"code": "CHANGED"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.item.refresh_from_db()
        self.assertNotEqual(self.item.code, "CHANGED")

    def test_mst_item_06_update_name(self):
        response = self.client.patch(self._detail_url(self.item.id), {"name": "更新後の名前"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.item.refresh_from_db()
        self.assertEqual(self.item.name, "更新後の名前")

    def test_mst_item_07_delete_success(self):
        response = self.client.delete(self._detail_url(self.item.id))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(Item.objects.filter(id=self.item.id).exists())

    def test_mst_item_08_delete_protected_by_unit_cost(self):
        self.create_unit_cost(item=self.item)
        response = self.client.delete(self._detail_url(self.item.id))
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("error", response.data)
        self.assertTrue(Item.objects.filter(id=self.item.id).exists())

    def test_mst_item_09_anonymous_rejected(self):
        self.client.force_authenticate(user=None)
        response = self.client.get(self.list_url)
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)


class ItemTypeChangeWithBomTests(MasterAPITestBase):
    """BOMに登録されている品目の区分は変更できない(BOMの親子区分の整合性を保つ)。"""

    def test_mst_item_type_bom_01_type_change_rejected_when_in_bom(self):
        from ..models import BillOfMaterial

        product = self.create_item(code="PRD-T", item_type="product")
        material = self.create_item(code="MAT-T", item_type="material")
        BillOfMaterial.objects.create(product=product, material=material, quantity=1)
        response = self.client.patch(
            reverse("master_api:item-detail", args=[material.id]), {"item_type": "product"}, format="json"
        )
        self.assertEqual(response.status_code, 400)
        material.refresh_from_db()
        self.assertEqual(material.item_type, "material")

    def test_mst_item_type_bom_02_type_change_allowed_when_not_in_bom(self):
        item = self.create_item(code="MAT-FREE", item_type="material")
        response = self.client.patch(
            reverse("master_api:item-detail", args=[item.id]), {"item_type": "intermediate"}, format="json"
        )
        self.assertEqual(response.status_code, 200)

    def test_mst_item_type_plan_01_type_change_rejected_when_used_in_plans(self):
        """生産計画の製品・所要部品に使われている品目は、その使い方ができない区分に変更できない。"""
        from django.utils import timezone

        from production.models import ProductionPlan, ProductionPlanMaterial

        product = self.create_item(code="PRD-USED", item_type="product")
        material = self.create_item(code="MAT-USED", item_type="material")
        now = timezone.now()
        plan = ProductionPlan.objects.create(
            plan_name="P", product_id=product.code, planned_quantity=1,
            planned_start_datetime=now, planned_end_datetime=now + timezone.timedelta(hours=1),
        )
        ProductionPlanMaterial.objects.create(production_plan=plan, material_id=material.code, quantity_per_unit=1, required_quantity=1)
        url = lambda item: reverse("master_api:item-detail", args=[item.id])  # noqa: E731
        self.assertEqual(self.client.patch(url(product), {"item_type": "material"}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(url(material), {"item_type": "product"}, format="json").status_code, 400)
        # 使い方が変わらない区分(中間品)への変更はできる
        self.assertEqual(self.client.patch(url(material), {"item_type": "intermediate"}, format="json").status_code, 200)


class ItemDefaultLocationsTests(MasterAPITestBase):
    """MST-ITEM-DEFLOC-* : 品番のデフォルト入庫場所の複数登録(主+追加)。"""

    def setUp(self):
        super().setUp()
        self.item = self.create_item(code="ITEM-DL")
        self.wh_a = self.create_warehouse(warehouse_number="WH-A")
        self.wh_b = self.create_warehouse(warehouse_number="WH-B", name="倉庫B")
        self.url = reverse("master_api:item-detail", args=[self.item.id])

    def test_mst_item_defloc_01_register_and_read_back_all_locations(self):
        response = self.client.patch(
            self.url,
            {
                "default_warehouse": "WH-A",
                "default_location": "A-01",
                "extra_default_locations": [
                    {"warehouse": "WH-A", "location": "A-02"},
                    {"warehouse": "WH-B", "location": "B-01"},
                ],
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.data)
        self.item.refresh_from_db()
        self.assertEqual(
            self.item.default_locations,
            [
                {"warehouse": "WH-A", "location": "A-01"},
                {"warehouse": "WH-A", "location": "A-02"},
                {"warehouse": "WH-B", "location": "B-01"},
            ],
        )
        row = self.client.get(reverse("master_api:item-list")).data["data"][0]
        self.assertEqual(len(row["default_locations"]), 3)

    def test_mst_item_defloc_02_extras_replaced_and_omitted_keeps(self):
        self.client.patch(self.url, {"extra_default_locations": [{"warehouse": "WH-A", "location": "A-02"}]}, format="json")
        self.client.patch(self.url, {"name": "改名"}, format="json")
        self.assertEqual(self.item.extra_default_locations.count(), 1)
        self.client.patch(self.url, {"extra_default_locations": [{"warehouse": "WH-B", "location": "B-05"}]}, format="json")
        self.assertEqual([e.location for e in self.item.extra_default_locations.all()], ["B-05"])
        self.client.patch(self.url, {"extra_default_locations": []}, format="json")
        self.assertEqual(self.item.extra_default_locations.count(), 0)

    def test_mst_item_defloc_03_duplicate_and_unknown_warehouse_rejected(self):
        response = self.client.patch(
            self.url,
            {
                "default_warehouse": "WH-A",
                "default_location": "A-01",
                "extra_default_locations": [{"warehouse": "WH-A", "location": "A-01"}],
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        response = self.client.patch(
            self.url, {"extra_default_locations": [{"warehouse": "NOPE", "location": "X"}]}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        response = self.client.patch(
            self.url, {"extra_default_locations": [{"warehouse": "WH-A", "location": "  "}]}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_mst_item_defloc_04_create_with_extras(self):
        response = self.client.post(
            reverse("master_api:item-list"),
            {"name": "新", "code": "ITEM-NEW2", "item_type": "material",
             "extra_default_locations": [{"warehouse": None, "location": "ANY-1"}]},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_201_CREATED, response.data)
        self.assertEqual(Item.objects.get(code="ITEM-NEW2").default_locations, [{"warehouse": "", "location": "ANY-1"}])
