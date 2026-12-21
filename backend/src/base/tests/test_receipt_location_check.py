from django.urls import reverse
from rest_framework import status

from .test_helpers import BaseAPITestBase


class ReceiptLocationCheckTests(BaseAPITestBase):
    """BASE-RCPCHK-* : スマホ入庫後の処理(ReceiptLocationCheckView)。"""

    def setUp(self):
        super().setUp()
        self.url = reverse("base_api:receipt-location-check")

    def test_base_rcpchk_01_default_is_none(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, {"mode": "none"})

    def test_base_rcpchk_02_update_and_get(self):
        for mode in ("strict", "warn", "none"):
            response = self.client.put(self.url, {"mode": mode}, format="json")
            self.assertEqual(response.status_code, status.HTTP_200_OK)
            self.assertEqual(self.client.get(self.url).data, {"mode": mode})

    def test_base_rcpchk_03_invalid_rejected(self):
        for bad in ("other", "", None, 1):
            response = self.client.put(self.url, {"mode": bad}, format="json")
            self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, bad)

    def test_base_rcpchk_04_non_admin_can_read_not_write(self):
        self.client.force_authenticate(user=self.user)
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_200_OK)
        response = self.client.put(self.url, {"mode": "strict"}, format="json")
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    def test_base_rcpchk_05_anonymous_rejected(self):
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_401_UNAUTHORIZED)
