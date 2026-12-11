from django.urls import reverse
from rest_framework import status

from ..feature_settings import MOBILE_MENU_KEYS
from .test_helpers import BaseAPITestBase


class MobileMenuTests(BaseAPITestBase):
    """BASE-MMENU-* : スマホ画面のメニューの表示・並び順(MobileMenuView)。"""

    def setUp(self):
        super().setUp()
        self.url = reverse("base_api:mobile-menu")

    def test_base_mmenu_01_default_all_visible(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, {"items": [{"key": k, "visible": True} for k in MOBILE_MENU_KEYS]})

    def test_base_mmenu_02_update_keeps_order_and_fills_missing(self):
        items = [{"key": "picking", "visible": True}, {"key": "goods_receipt", "visible": False}]
        response = self.client.put(self.url, {"items": items}, format="json")
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            self.client.get(self.url).data["items"],
            items + [{"key": "goods_issue", "visible": True}, {"key": "location_transfer", "visible": True}],
        )

    def test_base_mmenu_03_invalid_rejected(self):
        item = {"key": "picking", "visible": True}
        for bad in (None, "picking", [{"key": "unknown", "visible": True}], [{"key": "picking"}], [item, item]):
            response = self.client.put(self.url, {"items": bad}, format="json")
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, bad)

    def test_base_mmenu_04_non_admin_can_read_not_write(self):
        self.client.force_authenticate(user=self.user)
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_200_OK)
        response = self.client.put(self.url, {"items": []}, format="json")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_base_mmenu_05_mobile_screen_columns_saved_and_read(self):
        for data_type in ("goods_receipt_mobile", "goods_issue_mobile", "location_transfer_mobile"):
            url = reverse("base_api:model-display-setting-list")
            payload = [{"model_field_name": "warehouse", "display_order": 10, "is_list_display": False}]
            saved = self.client.post(f"{url}bulk-save/?data_type={data_type}", payload, format="json")
            self.assertEqual(saved.status_code, status.HTTP_200_OK, saved.data)
            response = self.client.get(url, {"data_type": data_type})
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            rows = response.data["results"] if isinstance(response.data, dict) else response.data
            self.assertEqual([r["model_field_name"] for r in rows], ["warehouse"])
