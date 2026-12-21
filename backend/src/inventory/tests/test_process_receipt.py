import uuid

from django.urls import reverse
from rest_framework import status

from inventory.models import Inventory, PurchaseOrder, Receipt, StockMovement

from .test_helpers import InventoryAPITestBase


class ProcessReceiptTests(InventoryAPITestBase):
    """PO-RECV-* : 入庫処理アクション (POST purchase-orders/process-receipt/)。"""

    def setUp(self):
        super().setUp()
        self.url = reverse("inventory_api:purchaseorder-process-receipt")
        self.po = self.create_purchase_order(order_number="PO-100", quantity=10)

    def test_po_recv_01_full_receipt_new_inventory(self):
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 10,
                "warehouse": self.warehouse_a.warehouse_number,
                "location": "A-01",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.po.refresh_from_db()
        self.assertEqual(self.po.received_quantity, 10)
        self.assertEqual(self.po.status, "fully_received")
        self.assertEqual(Receipt.objects.count(), 1)
        inventory = Inventory.objects.get(
            part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_a.warehouse_number, location="A-01"
        )
        self.assertEqual(inventory.quantity, 10)
        self.assertTrue(
            StockMovement.objects.filter(
                movement_type="incoming", reference_document=f"PO: {self.po.order_number}"
            ).exists()
        )

    def test_po_recv_02_partial_receipt(self):
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 6,
                "warehouse": self.warehouse_a.warehouse_number,
                "location": "A-01",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.po.refresh_from_db()
        self.assertEqual(self.po.received_quantity, 6)
        self.assertEqual(self.po.status, "partially_received")

    def test_po_recv_03_cumulative_receipts_complete_order(self):
        self.client.post(
            self.url,
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 6,
                "warehouse": self.warehouse_a.warehouse_number,
                "location": "A-01",
            },
            format="json",
        )
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 4,
                "warehouse": self.warehouse_a.warehouse_number,
                "location": "A-01",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.po.refresh_from_db()
        self.assertEqual(self.po.received_quantity, 10)
        self.assertEqual(self.po.status, "fully_received")

    def test_po_recv_04_adds_to_existing_inventory(self):
        self.create_inventory(warehouse=self.warehouse_a.warehouse_number, location="A-01", quantity=3)
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 5,
                "warehouse": self.warehouse_a.warehouse_number,
                "location": "A-01",
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        inventory = Inventory.objects.get(
            part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_a.warehouse_number, location="A-01"
        )
        self.assertEqual(inventory.quantity, 8)
        self.assertEqual(
            Inventory.objects.filter(
                part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_a.warehouse_number, location="A-01"
            ).count(),
            1,
        )

    def test_po_recv_05_missing_required_fields(self):
        response = self.client.post(self.url, {"purchase_order_id": str(self.po.id)}, format="json")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_po_recv_06_non_positive_received_quantity(self):
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 0,
                "warehouse": self.warehouse_a.warehouse_number,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_po_recv_07_purchase_order_not_found(self):
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(uuid.uuid4()),
                "received_quantity": 1,
                "warehouse": self.warehouse_a.warehouse_number,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    def test_po_recv_08_missing_part_number_rejected(self):
        po_no_part = PurchaseOrder.objects.create(order_number="PO-101", quantity=5)
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(po_no_part.id),
                "received_quantity": 1,
                "warehouse": self.warehouse_a.warehouse_number,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_po_recv_09_exceeding_remaining_quantity_rejected(self):
        response = self.client.post(
            self.url,
            {
                "purchase_order_id": str(self.po.id),
                "received_quantity": 11,
                "warehouse": self.warehouse_a.warehouse_number,
            },
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_po_recv_10_uses_po_default_warehouse_and_location(self):
        po = self.create_purchase_order(
            order_number="PO-102", quantity=5, warehouse=self.warehouse_b.warehouse_number, location="B-01"
        )
        response = self.client.post(
            self.url, {"purchase_order_id": str(po.id), "received_quantity": 5}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(
            Inventory.objects.filter(
                part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_b.warehouse_number, location="B-01"
            ).exists()
        )

    def test_po_recv_10a_falls_back_to_item_default_warehouse_and_location(self):
        """発注にも入力にも倉庫・棚番が無い場合は、品番マスタのデフォルトで入庫する。"""
        self.item1.default_warehouse = self.warehouse_b.warehouse_number
        self.item1.default_location = "B-09"
        self.item1.save()
        po = self.create_purchase_order(order_number="PO-104", quantity=5)
        response = self.client.post(
            self.url, {"purchase_order_id": str(po.id), "received_quantity": 5}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(
            Inventory.objects.filter(
                part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_b.warehouse_number, location="B-09"
            ).exists()
        )

    def test_po_recv_10b_item_default_location_not_used_for_other_warehouse(self):
        """入庫倉庫が品番マスタのデフォルト倉庫と異なる場合、デフォルト棚番は当てはめない。"""
        self.item1.default_warehouse = self.warehouse_b.warehouse_number
        self.item1.default_location = "B-09"
        self.item1.save()
        po = self.create_purchase_order(order_number="PO-105", quantity=5)
        response = self.client.post(
            self.url,
            {"purchase_order_id": str(po.id), "received_quantity": 5, "warehouse": self.warehouse_a.warehouse_number},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(
            Inventory.objects.filter(
                part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_a.warehouse_number, location=""
            ).exists()
        )

    def test_po_recv_10c_po_values_take_priority_over_item_default(self):
        """発注に倉庫・棚番があれば、品番マスタのデフォルトより発注を優先する。"""
        self.item1.default_warehouse = self.warehouse_a.warehouse_number
        self.item1.default_location = "A-09"
        self.item1.save()
        po = self.create_purchase_order(
            order_number="PO-106", quantity=5, warehouse=self.warehouse_b.warehouse_number, location="B-01"
        )
        response = self.client.post(
            self.url, {"purchase_order_id": str(po.id), "received_quantity": 5}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(
            Inventory.objects.filter(
                part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_b.warehouse_number, location="B-01"
            ).exists()
        )

    def test_po_recv_10g_multiple_item_defaults_use_location_of_receiving_warehouse(self):
        """デフォルト入庫場所が複数ある場合、入庫倉庫に合う場所(主→追加の順)を補う。"""
        from master.models import ItemDefaultLocation

        self.item1.default_warehouse = self.warehouse_a.warehouse_number
        self.item1.default_location = "A-09"
        self.item1.save()
        ItemDefaultLocation.objects.create(item=self.item1, warehouse_rel=self.warehouse_b, location="B-09")
        po = self.create_purchase_order(order_number="PO-108", quantity=5)
        response = self.client.post(
            self.url,
            {"purchase_order_id": str(po.id), "received_quantity": 5, "warehouse": self.warehouse_b.warehouse_number},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertTrue(
            Inventory.objects.filter(
                part_number_rel_id=self.item1.code, warehouse_rel_id=self.warehouse_b.warehouse_number, location="B-09"
            ).exists()
        )

    def test_po_recv_10f_list_exposes_item_default_locations(self):
        from master.models import ItemDefaultLocation

        self.item1.default_location = "A-09"
        self.item1.save()
        ItemDefaultLocation.objects.create(item=self.item1, warehouse_rel=self.warehouse_b, location="B-09")
        po = self.create_purchase_order(order_number="PO-109", quantity=5)
        data = self.client.get(reverse("inventory_api:purchaseorder-list")).data
        rows = data["results"]
        row = next(r for r in rows if r["order_number"] == "PO-109")
        self.assertEqual(
            row["item_default_locations"],
            [{"warehouse": "", "location": "A-09"}, {"warehouse": self.warehouse_b.warehouse_number, "location": "B-09"}],
        )

    def test_po_recv_10d_explicit_empty_location_means_no_shelf(self):
        """棚番を空欄で明示した場合は、発注・品番マスタの棚番で補わず棚番なしで入庫する。"""
        self.item1.default_location = "A-09"
        self.item1.save()
        po = self.create_purchase_order(
            order_number="PO-107", quantity=5, warehouse=self.warehouse_a.warehouse_number, location="A-01"
        )
        response = self.client.post(
            self.url, {"purchase_order_id": str(po.id), "received_quantity": 5, "location": ""}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        self.assertTrue(Inventory.objects.filter(part_number_rel_id=self.item1.code, location="").exists())

    def test_po_recv_10e_po_location_not_used_for_other_warehouse(self):
        """入庫倉庫を発注の倉庫から変えた場合、発注の棚番(別倉庫の棚)は当てはめない。"""
        po = self.create_purchase_order(
            order_number="PO-108", quantity=5, warehouse=self.warehouse_a.warehouse_number, location="A-01"
        )
        response = self.client.post(
            self.url,
            {"purchase_order_id": str(po.id), "received_quantity": 5, "warehouse": self.warehouse_b.warehouse_number},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK, response.content)
        inventory = Inventory.objects.get(part_number_rel_id=self.item1.code)
        self.assertEqual((inventory.warehouse, inventory.location), (self.warehouse_b.warehouse_number, ""))

    def test_po_recv_11_no_warehouse_available_rejected(self):
        po_no_wh = self.create_purchase_order(order_number="PO-103", quantity=5)
        response = self.client.post(
            self.url, {"purchase_order_id": str(po_no_wh.id), "received_quantity": 5}, format="json"
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_po_recv_12_canceled_order_rejected(self):
        self.po.status = "canceled"
        self.po.save()
        response = self.client.post(
            self.url,
            {"purchase_order_id": str(self.po.id), "received_quantity": 1, "warehouse": self.warehouse_a.warehouse_number},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(Receipt.objects.exists())

    def test_po_recv_13_null_location_and_unknown_warehouse(self):
        """location/warehouse に null を送っても500にならず、存在しない倉庫は400になる。"""
        response = self.client.post(
            self.url,
            {"purchase_order_id": str(self.po.id), "received_quantity": 1, "warehouse": None, "location": None},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        response = self.client.post(
            self.url,
            {"purchase_order_id": str(self.po.id), "received_quantity": 1, "warehouse": "NO-SUCH-WH"},
            format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(Receipt.objects.exists())
