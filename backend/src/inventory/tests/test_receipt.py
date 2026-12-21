from django.urls import reverse
from rest_framework import status

from inventory.models import Inventory, Receipt, StockMovement

from .test_helpers import InventoryAPITestBase


class ReceiptCrudTests(InventoryAPITestBase):
    """RCP-CRUD-* : 入庫実績 標準CRUD (ReceiptViewSet)。"""

    def setUp(self):
        super().setUp()
        self.po = self.create_purchase_order(order_number="PO-300", quantity=10)
        self.receipt = Receipt.objects.create(
            purchase_order=self.po, received_quantity=5, warehouse=self.warehouse_a.warehouse_number
        )

    def test_rcp_crud_01_list(self):
        url = reverse("inventory_api:receipt-list")
        response = self.client.get(url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["count"], 1)

    def test_rcp_crud_02_retrieve_and_update_remarks_only(self):
        """入庫実績は参照と備考の更新のみ可能。作成・削除・数量変更は在庫と整合しなくなるため不可。"""
        detail_url = reverse("inventory_api:receipt-detail", kwargs={"pk": self.receipt.id})
        response = self.client.get(detail_url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["received_quantity"], 5)

        list_url = reverse("inventory_api:receipt-list")
        create_response = self.client.post(
            list_url,
            {
                "purchase_order": str(self.po.id),
                "received_quantity": 2,
                "warehouse": self.warehouse_a.warehouse_number,
            },
            format="json",
        )
        self.assertEqual(create_response.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)

        update_response = self.client.patch(
            detail_url, {"remarks": "更新済み", "received_quantity": 99}, format="json"
        )
        self.assertEqual(update_response.status_code, status.HTTP_200_OK)
        self.assertEqual(update_response.data["remarks"], "更新済み")
        self.receipt.refresh_from_db()
        self.assertEqual(self.receipt.received_quantity, 5)

        delete_response = self.client.delete(detail_url)
        self.assertEqual(delete_response.status_code, status.HTTP_405_METHOD_NOT_ALLOWED)
        self.assertTrue(Receipt.objects.filter(pk=self.receipt.pk).exists())


class ReceiptCorrectionTests(InventoryAPITestBase):
    """RCP-FIX-* : 入庫数量の修正・入庫取消 (ReceiptViewSet.adjust-quantity / cancel)。"""

    def setUp(self):
        super().setUp()
        self.po = self.create_purchase_order(order_number="PO-400", quantity=10)
        response = self.client.post(
            reverse("inventory_api:purchaseorder-process-receipt"),
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 6,
                "warehouse": self.warehouse_a.warehouse_number,
                "location": "A-01",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.receipt = Receipt.objects.get(purchase_order=self.po)
        self.inventory = Inventory.objects.get(part_number_rel_id=self.item1.code, location="A-01")

    def _adjust(self, quantity):
        url = reverse("inventory_api:receipt-adjust-quantity", kwargs={"pk": self.receipt.id})
        return self.client.post(url, {"received_quantity": quantity}, format="json")

    def _cancel(self):
        return self.client.post(reverse("inventory_api:receipt-cancel", kwargs={"pk": self.receipt.id}))

    def test_rcp_fix_01_decrease(self):
        self.assertEqual(self._adjust(4).status_code, status.HTTP_200_OK)
        self.po.refresh_from_db()
        self.inventory.refresh_from_db()
        self.receipt.refresh_from_db()
        self.assertEqual((self.po.received_quantity, self.inventory.quantity, self.receipt.received_quantity), (4, 4, 4))
        self.assertEqual(self.po.status, "partially_received")
        self.assertTrue(StockMovement.objects.filter(movement_type="outgoing", quantity=2).exists())

    def test_rcp_fix_02_increase_to_full(self):
        self.assertEqual(self._adjust(10).status_code, status.HTTP_200_OK)
        self.po.refresh_from_db()
        self.inventory.refresh_from_db()
        self.assertEqual((self.po.received_quantity, self.inventory.quantity, self.po.status), (10, 10, "fully_received"))

    def test_rcp_fix_03_increase_over_order_quantity(self):
        self.assertEqual(self._adjust(11).status_code, status.HTTP_400_BAD_REQUEST)
        self.inventory.refresh_from_db()
        self.assertEqual(self.inventory.quantity, 6)

    def test_rcp_fix_04_decrease_blocked_when_stock_consumed(self):
        Inventory.objects.filter(pk=self.inventory.pk).update(quantity=2)
        self.assertEqual(self._adjust(3).status_code, status.HTTP_400_BAD_REQUEST)
        self.po.refresh_from_db()
        self.assertEqual(self.po.received_quantity, 6)

    def test_rcp_fix_05_decrease_blocked_when_reserved(self):
        Inventory.objects.filter(pk=self.inventory.pk).update(reserved=5)
        self.assertEqual(self._adjust(4).status_code, status.HTTP_400_BAD_REQUEST)

    def test_rcp_fix_06_zero_quantity_rejected(self):
        self.assertEqual(self._adjust(0).status_code, status.HTTP_400_BAD_REQUEST)

    def test_rcp_fix_07_cancel(self):
        self.assertEqual(self._cancel().status_code, status.HTTP_200_OK)
        self.po.refresh_from_db()
        self.inventory.refresh_from_db()
        self.assertEqual((self.po.received_quantity, self.inventory.quantity, self.po.status), (0, 0, "pending"))
        self.assertFalse(Receipt.objects.filter(pk=self.receipt.pk).exists())

    def test_rcp_fix_08_cancel_blocked_when_stock_missing(self):
        Inventory.objects.filter(pk=self.inventory.pk).update(quantity=0)
        self.assertEqual(self._cancel().status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(Receipt.objects.filter(pk=self.receipt.pk).exists())

    def test_rcp_fix_09_filter_by_purchase_order(self):
        url = reverse("inventory_api:receipt-list")
        self.assertEqual(self.client.get(url, {"purchase_order": str(self.po.id)}).data["count"], 1)
        self.assertEqual(self.client.get(url, {"purchase_order": "invalid"}).data["count"], 0)

    def test_rcp_fix_10_active_status_filter_excludes_canceled(self):
        canceled = self.create_purchase_order(order_number="PO-401", status="canceled")
        url = reverse("inventory_api:purchaseorder-list")
        numbers = {r["order_number"] for r in self.client.get(url, {"search_status": "active"}).data["results"]}
        self.assertIn("PO-400", numbers)
        self.assertNotIn(canceled.order_number, numbers)
