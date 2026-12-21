import datetime

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, models, transaction
from django.db.models import (
    F,
    ProtectedError,
    Q,
    Sum,
)
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAdminUser, IsAuthenticated
from rest_framework.response import Response

from base.feature_settings import apply_terms
from base.pagination import StandardResultsSetPagination
from base.responses import error_response
from base.viewsets import IntegrityErrorAsBadRequestMixin
from master.models import WarehouseLocation

from . import services
from .models import (
    Inventory,
    PurchaseOrder,
    Receipt,
    SalesOrder,
    StockMovement,
)
from .serializers import (
    InventorySerializer,
    PurchaseOrderSerializer,
    ReceiptSerializer,
    SalesOrderSerializer,
    StockMovementSerializer,
)


def date_query_param(request, name):
    """
    日付のクエリパラメータ(YYYY-MM-DD)を date で返す(未指定は None)。
    形式が不正な値をそのまま絞り込みに渡すと500になるため、400(入力エラー)として返す。
    """
    value = request.query_params.get(name)
    if not value:
        return None
    try:
        return datetime.date.fromisoformat(value)
    except ValueError:
        raise ValidationError({name: "日付は YYYY-MM-DD の形式で指定してください。"}) from None


# --- ViewSets ---


class ReceiptViewSet(
    mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.UpdateModelMixin, viewsets.GenericViewSet
):
    """
    API endpoint that allows receipts to be viewed or edited.
    入庫実績の作成は在庫計上と連動する purchase-orders/process-receipt/ でのみ行い、
    削除は在庫との整合性が崩れるため提供しない(更新は備考のみ)。
    """

    queryset = Receipt.objects.all().select_related("purchase_order", "operator").order_by("-received_date")
    serializer_class = ReceiptSerializer
    pagination_class = StandardResultsSetPagination
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        queryset = super().get_queryset()
        purchase_order = self.request.query_params.get("purchase_order")
        if purchase_order:
            try:
                queryset = queryset.filter(purchase_order_id=purchase_order)
            except (ValueError, DjangoValidationError):
                return queryset.none()
        return queryset

    @action(detail=True, methods=["post"], url_path="adjust-quantity")
    def adjust_quantity(self, request, pk=None):
        """入庫数量を修正する。在庫・発注の入庫済数量・状態を連動して更新する。"""
        try:
            quantity = int(request.data.get("received_quantity"))
        except (ValueError, TypeError):
            return error_response("入庫数量は正の整数である必要があります。")
        try:
            po = services.adjust_receipt_quantity(pk, quantity, request.user)
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code, code=getattr(e, "code", None))
        return Response({"message": f"発注 {po.order_number} の入庫数量を修正しました。", "order_number": po.order_number})

    @action(detail=True, methods=["post"], url_path="cancel")
    def cancel(self, request, pk=None):
        """入庫を取り消す。在庫を戻し、入庫実績を削除して発注を入庫前の状態へ戻す。"""
        try:
            po = services.cancel_receipt(pk, request.user)
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code, code=getattr(e, "code", None))
        return Response({"message": f"発注 {po.order_number} の入庫を取り消しました。", "order_number": po.order_number})


class InventoryViewSet(IntegrityErrorAsBadRequestMixin, viewsets.ModelViewSet):
    """
    API endpoint that allows inventory to be viewed or edited.
    同じ品番・倉庫・棚番・用途の在庫行が既にある場合の作成は、一意制約違反を 400 で返す。
    """

    serializer_class = InventorySerializer
    pagination_class = StandardResultsSetPagination
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        part_number_query = self.request.query_params.get("part_number_query", None)
        warehouse_query = self.request.query_params.get("warehouse_query", None)
        location_query = self.request.query_params.get("location_query", None)
        hide_zero_stock_query = self.request.query_params.get("hide_zero_stock_query", "false").lower() == "true"

        filters = Q()
        if part_number_query:
            filters &= Q(part_number_rel__code__icontains=part_number_query)
        if warehouse_query:
            filters &= Q(warehouse_rel__warehouse_number__icontains=warehouse_query)
        if location_query:
            filters &= Q(location__icontains=location_query)
        # 品名(品番マスターの名称)。ページ項目表示設定で「品名」を検索項目にした場合に画面から送られる
        part_name_query = self.request.query_params.get("part_name_query")
        if part_name_query:
            filters &= Q(part_number_rel__name__icontains=part_name_query)
        # 用途で絞り込む。"none" は汎用(用途なし)のみ。
        purpose_query = self.request.query_params.get("purpose_query")
        if purpose_query == "none":
            filters &= Q(purpose_rel__isnull=True)
        elif purpose_query:
            filters &= Q(purpose_rel__code__icontains=purpose_query)

        # 一覧の各行で参照する外部キー(用途を含む)はまとめて取得する(行ごとの追加クエリを出さない)
        queryset = Inventory.objects.filter(filters).select_related("part_number_rel", "warehouse_rel", "purpose_rel")

        if hide_zero_stock_query:
            queryset = queryset.filter(is_active=True, is_allocatable=True, quantity__gt=F("reserved"))

        return queryset.order_by("part_number_rel__code", "warehouse_rel__warehouse_number", "location")

    def destroy(self, request, *args, **kwargs):
        inventory = self.get_object()
        # 0かどうかの確認から削除までの間に入庫・引当が入らないよう、行をロックして確認する
        with transaction.atomic():
            inventory = Inventory.objects.select_for_update().get(pk=inventory.pk)
            if inventory.quantity > 0 or inventory.reserved > 0:
                # 在庫数や引当が残ったまま削除すると入出庫履歴なしに在庫が消えるため、先に在庫調整で0にさせる
                return error_response(
                    "在庫数または引当済数量が0でない在庫は削除できません。在庫調整で0にしてから削除してください。"
                )
            self.perform_destroy(inventory)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=["get"], url_path="by-location")
    def by_location(self, request):
        warehouse = request.query_params.get("warehouse")
        location = request.query_params.get("location")

        if not warehouse or location is None:
            return error_response("倉庫(warehouse)と棚番(location)は必須のクエリパラメータです。")

        inventory_items = Inventory.objects.filter(
            warehouse_rel__warehouse_number=warehouse, location=location, quantity__gt=0
        ).order_by("part_number_rel__code")

        serializer = self.get_serializer(inventory_items, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=["post"], url_path="move")
    def move(self, request, pk=None):
        source_inventory = self.get_object()
        try:
            quantity_to_move = int(request.data.get("quantity_to_move"))
        except (TypeError, ValueError):
            return error_response("無効なリクエストデータです。")

        try:
            services.move_inventory(
                source_inventory.pk,
                quantity_to_move,
                request.data.get("target_warehouse"),
                request.data.get("target_location"),
                request.user,
                confirm_mixed_purpose=request.data.get("confirm_mixed_purpose") is True,
            )
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code, code=getattr(e, "code", None))
        except IntegrityError:
            return error_response("移動先の品番/倉庫/棚番の組み合わせが既に別の在庫レコードとして存在します。")
        return Response({"message": "在庫を正常に移動しました。"})

    @action(detail=True, methods=["post"], url_path="change-purpose")
    def change_purpose(self, request, pk=None):
        """
        在庫の用途を変更する(例: A製品用の在庫を緊急時に汎用へ切り替える)。
        Request body: {"quantity": 5, "purpose": "" (空は汎用), "reason": "緊急対応"}
        """
        inventory = self.get_object()
        try:
            quantity = int(request.data.get("quantity"))
        except (TypeError, ValueError):
            return error_response("変更する数量は数値である必要があります。")

        try:
            services.change_inventory_purpose(
                inventory.pk, quantity, request.data.get("purpose"), request.data.get("reason"), request.user,
                confirm_mixed_purpose=request.data.get("confirm_mixed_purpose") is True,
            )
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code, code=getattr(e, "code", None))
        return Response({"message": "在庫の用途を変更しました。"})

    @action(detail=True, methods=["post"], url_path="adjust")
    def adjust(self, request, pk=None):
        """
        在庫数量や棚番を直接調整します。
        """
        inventory = self.get_object()
        new_quantity = request.data.get("quantity")
        if new_quantity is None:
            return error_response("数量は必須です。")
        try:
            new_quantity = int(new_quantity)
        except (TypeError, ValueError):
            return error_response("数量は数値である必要があります。")

        try:
            services.adjust_inventory(
                inventory.pk,
                new_quantity,
                request.data.get("location"),
                request.user,
                confirm_mixed_purpose=request.data.get("confirm_mixed_purpose") is True,
            )
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code, code=getattr(e, "code", None))
        except IntegrityError:
            return error_response("移動先の品番/倉庫/棚番の組み合わせが既に別の在庫レコードとして存在します。")
        return Response({"message": "在庫を正常に調整しました。"})


# 入庫予定の検索項目として画面から `search_<フィールド名>` で送られうる文字列フィールド
PURCHASE_ORDER_TEXT_SEARCH_FIELDS = (
    "item",
    "product_name",
    "parent_part_number",
    "instruction_document",
    "model_type",
    "color_info",
    "delivery_destination",
    "delivery_source",
    "location",
    "remarks1",
    "remarks2",
    "remarks3",
    "remarks4",
    "remarks5",
)


PURCHASE_ORDER_INTEGER_SEARCH_FIELDS = ("quantity", "received_quantity", "delivered_quantity")


class PurchaseOrderViewSet(viewsets.ModelViewSet):
    """
    API endpoint that allows purchase orders to be viewed or edited.
    """

    serializer_class = PurchaseOrderSerializer
    pagination_class = StandardResultsSetPagination

    def get_permissions(self):
        # 予定の削除は誤操作の影響が大きいため、管理者(スタッフ)のみに限定する
        if self.action == "destroy":
            return [IsAdminUser()]
        return super().get_permissions()

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        try:
            self.perform_destroy(instance)
        except ProtectedError:
            return error_response("この発注は入庫実績が関連付けられているため削除できません。")
        return Response(status=status.HTTP_204_NO_CONTENT)
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        filters = Q()
        search_params_text = {
            "search_order_number": "order_number__icontains",
            "search_shipment_number": "shipment_number__icontains",
            "search_supplier": "supplier_rel__name__icontains",
            "search_part_number": "part_number_rel__code__icontains",
            "search_warehouse": "warehouse_rel__warehouse_number__icontains",
            "search_purpose": "purpose_rel__code__icontains",
        }
        # 表示設定で検索項目にできる文字列フィールドは、画面から `search_<フィールド名>` で送られてくる
        for field_name in PURCHASE_ORDER_TEXT_SEARCH_FIELDS:
            search_params_text[f"search_{field_name}"] = f"{field_name}__icontains"
        for param, field_lookup in search_params_text.items():
            value = self.request.query_params.get(param)
            if value:
                filters &= Q(**{field_lookup: value})

        # Add a general search parameter 'search_q' for mobile view
        search_q = self.request.query_params.get("search_q")
        if search_q:
            filters &= (
                Q(order_number__icontains=search_q)
                | Q(part_number_rel__code__icontains=search_q)
                | Q(product_name__icontains=search_q)
                | Q(supplier_rel__name__icontains=search_q)
                | Q(item__icontains=search_q)
                | Q(model_type__icontains=search_q)
            )

        # 数値項目は完全一致。数値でない入力は無視する(StockMovementの数量検索と同じ扱い)
        for field_name in PURCHASE_ORDER_INTEGER_SEARCH_FIELDS:
            value = self.request.query_params.get(f"search_{field_name}")
            if value:
                try:
                    filters &= Q(**{field_name: int(value)})
                except ValueError:
                    pass

        search_item_product_name = self.request.query_params.get("search_item_product_name")
        if search_item_product_name:
            filters &= Q(item__icontains=search_item_product_name) | Q(product_name__icontains=search_item_product_name)

        search_status = self.request.query_params.get("search_status")
        if search_status:
            # フロントエンドから 'received' が来た場合、両方の入庫済みステータスを検索対象とする
            if search_status == "received":
                filters &= Q(status__in=[PurchaseOrder.Status.PARTIALLY_RECEIVED, PurchaseOrder.Status.FULLY_RECEIVED])
            # 'receivable' はまだ入庫できる(残数量がある)未入庫・一部入庫の両方を検索対象とする
            elif search_status == "receivable":
                filters &= Q(status__in=[PurchaseOrder.Status.PENDING, PurchaseOrder.Status.PARTIALLY_RECEIVED])
            # 'active' はキャンセル以外のすべて(未入庫・一部入庫・入庫済み)
            elif search_status == "active":
                filters &= ~Q(status=PurchaseOrder.Status.CANCELED)
            else:
                filters &= Q(status=search_status)

        date_filters_map = {
            "search_order_date_from": "order_date__date__gte",
            "search_order_date_to": "order_date__date__lte",
            "search_expected_arrival_from": "expected_arrival__date__gte",
            "search_expected_arrival_to": "expected_arrival__date__lte",
        }
        for param, field_lookup in date_filters_map.items():
            value = date_query_param(self.request, param)
            if value:
                filters &= Q(**{field_lookup: value})

        return PurchaseOrder.objects.filter(filters).select_related(
            "part_number_rel", "supplier_rel", "warehouse_rel", "purpose_rel"
        ).prefetch_related("part_number_rel__extra_default_locations").order_by(
            F("expected_arrival").asc(nulls_last=True), "order_number"
        )

    @action(detail=False, methods=["post"], url_path="process-receipt")
    def process_receipt(self, request):
        """
        指定された発注IDに基づいて入庫処理を行う。
        - Receipt（入庫実績）レコードを作成
        - Inventory（在庫）を更新
        - StockMovement（在庫移動履歴）を作成
        - PurchaseOrder（発注）のステータスを更新
        """
        purchase_order_id = request.data.get("purchase_order_id")
        received_quantity_str = request.data.get("received_quantity")
        if not all([purchase_order_id, received_quantity_str]):
            return error_response("必須項目が不足しています。")
        try:
            received_quantity = int(received_quantity_str)
        except (ValueError, TypeError):
            return error_response("入庫数量は正の整数である必要があります。")

        try:
            po = services.receive_purchase_order(
                purchase_order_id,
                received_quantity,
                str(request.data.get("warehouse") or "").strip(),
                # 棚番は未指定(None)と空欄の明示(棚番なし)を区別する。未指定なら発注・品番マスタの棚番で補う
                None if request.data.get("location") is None else str(request.data.get("location")).strip(),
                request.user,
                confirm_mixed_purpose=request.data.get("confirm_mixed_purpose") is True,
                **(
                    {"purpose": str(request.data.get("purpose") or "").strip()}
                    if "purpose" in request.data
                    else {}
                ),
            )
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code, code=getattr(e, "code", None))
        registered = False
        if request.data.get("register_default_location") is True:
            registered = services.register_item_default_location(
                po.part_number,
                str(request.data.get("warehouse") or "").strip() or po.warehouse,
                str(request.data.get("location") or "").strip() or po.location,
            )
        return Response(
            {
                "message": f"発注 {po.order_number} の入庫処理が正常に完了しました。",
                "order_number": po.order_number,
                "default_location_registered": registered,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=["post"], url_path="bulk-upsert")
    def bulk_upsert(self, request):
        """
        外部システム連携用に、入庫予定を発注番号をキーに一括で登録・更新する(最大500件)。
        1件ずつ反映し、失敗した件があってもほかの件は取り消さず、結果を1件ずつ返す。
        """
        rows = request.data.get("items") if isinstance(request.data, dict) else None
        if not isinstance(rows, list) or not rows:
            return error_response("items に入庫予定の配列を指定してください。")
        limit = services.PURCHASE_ORDER_BULK_UPSERT_MAX
        if len(rows) > limit:
            return error_response(f"一度に送れる入庫予定は{limit}件までです(送信件数: {len(rows)}件)。")

        results = services.bulk_upsert_purchase_orders(rows)
        summary = {key: sum(1 for r in results if r["result"] == key) for key in ("created", "updated", "error")}
        return Response(
            {
                "message": (
                    f"入庫予定の一括登録・更新が完了しました"
                    f"(登録 {summary['created']}件、更新 {summary['updated']}件、エラー {summary['error']}件)。"
                ),
                "summary": summary,
                "results": results,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=["get"], url_path="distinct-values")
    def distinct_values(self, request):
        """
        指定されたフィールドのユニークな値のリストを返します。
        CharFieldのみを対象とします。
        """
        field_name = request.query_params.get("field")

        # セキュリティ: CharField 型のフィールドのみを許可
        allowed_fields = [f.name for f in PurchaseOrder._meta.get_fields() if isinstance(f, models.CharField)]

        if not field_name or field_name not in allowed_fields:
            return error_response("Invalid or missing field parameter.")

        # 空やNULLでない値のみを取得し、ソートする
        values = (
            PurchaseOrder.objects.filter(**{f"{field_name}__isnull": False})
            .exclude(**{f"{field_name}": ""})
            .values_list(field_name, flat=True)
            .distinct()
            .order_by(field_name)
        )

        return Response(list(values))


class SalesOrderViewSet(viewsets.ModelViewSet):
    """
    API endpoint that allows sales orders to be viewed or edited.
    """

    serializer_class = SalesOrderSerializer
    pagination_class = StandardResultsSetPagination
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        filters = Q()
        search_order_number = self.request.query_params.get("search_order_number")
        if search_order_number:
            filters &= Q(order_number__icontains=search_order_number)

        search_item = self.request.query_params.get("search_item")
        if search_item:
            filters &= Q(item_rel__code__icontains=search_item)

        search_warehouse = self.request.query_params.get("search_warehouse")
        if search_warehouse:
            filters &= Q(warehouse_rel__warehouse_number__icontains=search_warehouse)

        search_purpose = self.request.query_params.get("search_purpose")
        if search_purpose:
            filters &= Q(purpose_rel__code__icontains=search_purpose)

        search_status = self.request.query_params.get("search_status")
        if search_status:
            filters &= Q(status=search_status)

        # 出庫先ラインでの絞り込み("none" はライン未指定)
        search_line = self.request.query_params.get("search_line")
        if search_line == "none":
            filters &= Q(line_rel__isnull=True)
        elif search_line:
            filters &= Q(line_rel__code=search_line)

        # 出庫予定日(日付)の期間絞り込み
        for param, field_lookup in {
            "search_expected_shipment_from": "expected_shipment__date__gte",
            "search_expected_shipment_to": "expected_shipment__date__lte",
        }.items():
            value = date_query_param(self.request, param)
            if value:
                filters &= Q(**{field_lookup: value})

        # モバイル出庫画面の横断検索
        search_q = self.request.query_params.get("search_q")
        if search_q:
            filters &= (
                Q(order_number__icontains=search_q)
                | Q(item_rel__code__icontains=search_q)
                | Q(item_rel__name__icontains=search_q)
                | Q(warehouse_rel__warehouse_number__icontains=search_q)
            )

        queryset = SalesOrder.objects.filter(filters)
        # 出庫画面向け: 材料引当用の内部受注は出庫APIの対象外のため一覧から除外できるようにする
        if self.request.query_params.get("exclude_internal", "false").lower() == "true":
            queryset = queryset.exclude(order_number__startswith=SalesOrder.INTERNAL_ORDER_PREFIX)

        queryset = queryset.select_related("item_rel", "warehouse_rel", "purpose_rel", "line_rel")
        # ラインごとにまとめて表示する場合は、出庫先ライン順(ライン未指定は最後)に並べる
        if self.request.query_params.get("group_by_line", "false").lower() == "true":
            return queryset.order_by(F("line_rel__code").asc(nulls_last=True), "expected_shipment", "order_number")
        return queryset.order_by("expected_shipment", "order_number")

    def update(self, request, *args, **kwargs):
        instance = self.get_object()
        if instance.is_internal:
            return error_response(services.internal_order_error(instance).message)
        return super().update(request, *args, **kwargs)

    def get_permissions(self):
        # 予定の削除は誤操作の影響が大きいため、管理者(スタッフ)のみに限定する
        if self.action == "destroy":
            return [IsAdminUser()]
        return super().get_permissions()

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        try:
            services.delete_sales_order(instance.pk)
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"], url_path="change-status")
    def change_status(self, request, pk=None):
        """
        出庫予定をキャンセル(status=canceled)、またはキャンセル取り消し(status=pending)します。
        キャンセル時は受注の引当を解放します。出庫済数量がある受注はキャンセルできません。
        """
        instance = self.get_object()
        new_status = request.data.get("status")
        if not new_status:
            return error_response("status is required.")
        try:
            instance = services.change_sales_order_status(instance.pk, new_status)
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code)
        return Response(self.get_serializer(instance).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"], url_path="location-map")
    def location_map(self, request, pk=None):
        """
        受注品目の在庫がある棚をハイライトするための、倉庫レイアウト情報を返します。
        ロケーションの対応付けは WarehouseLocation.code と Inventory.location の文字列一致で行う。
        """
        order = self.get_object()
        warehouse = order.warehouse_rel
        if warehouse is None:
            return error_response(apply_terms(f"受注 {order.order_number} に出庫倉庫が設定されていません。"))

        # 無効な在庫と、この受注の用途で使えない在庫(他の用途の在庫)は、出庫できる棚として数えない
        usable_purposes = models.Q(purpose_rel__isnull=True)
        if order.purpose_rel_id:
            usable_purposes |= models.Q(purpose_rel=order.purpose_rel)
        qty_by_location = {
            row["location"]: row["total_qty"]
            for row in Inventory.objects.filter(
                usable_purposes,
                warehouse_rel=warehouse,
                part_number_rel=order.item_rel,
                is_active=True,
                quantity__gt=0,
            )
            .values("location")
            .annotate(total_qty=Sum(F("quantity") - F("reserved")))
        }

        locations = [
            {
                "code": loc.code,
                "name": loc.name,
                "pos_x": loc.pos_x,
                "pos_y": loc.pos_y,
                "width": loc.width,
                "height": loc.height,
                "quantity": qty_by_location.get(loc.code, 0),
                "highlighted": loc.code in qty_by_location,
            }
            for loc in WarehouseLocation.objects.filter(warehouse__warehouse_number=warehouse.warehouse_number)
        ]

        return Response(
            {
                "data": {
                    "warehouse": {
                        "warehouse_number": warehouse.warehouse_number,
                        "name": warehouse.name,
                        "cols": warehouse.layout_cols,
                        "rows": warehouse.layout_rows,
                    },
                    "locations": locations,
                },
            }
        )

    @action(detail=False, methods=["post"])
    def allocate(self, request):
        """
        受注に対して在庫を引き当てます（reservedを増やし、SalesOrderを作成/検証します）。

        Request body:
        {
          "sales_order_reference": "SO12345",
          "allocations": [
            {"part_number": "PN001", "warehouse": "WH-A", "quantity_to_reserve": 10}
          ],
          "purpose": "PRD-A"   # 省略可。新規受注の用途(その用途→汎用の順で引当)。空は汎用のみ
        }
        """
        try:
            sales_order, summary = services.allocate_sales_order(
                request.data.get("sales_order_reference"),
                request.data.get("allocations"),
                **({"purpose": request.data.get("purpose")} if "purpose" in request.data else {}),
            )
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code)
        return Response(
            {
                "message": "在庫を正常に引き当てました。",
                "sales_order_reference": sales_order.order_number,
                "sales_order_id": sales_order.id,
                "allocations_summary": summary,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=False, methods=["post"])
    def issue(self, request):
        """
        受注に対して出庫処理を行います（在庫と引当を消費し、受注を出庫済みにします）。

        Request body: {"order_id": "uuid", "quantity_to_ship": 10}
        """
        order_id = request.data.get("order_id")
        quantity_to_ship_str = request.data.get("quantity_to_ship")
        if not order_id or quantity_to_ship_str is None:
            return error_response("order_id と quantity_to_ship は必須です。")
        try:
            quantity_to_ship = int(quantity_to_ship_str)
        except (TypeError, ValueError):
            return error_response(apply_terms("出庫数量は有効な数値である必要があります。"))

        try:
            sales_order = services.issue_sales_order(order_id, quantity_to_ship, request.user)
        except services.InventoryServiceError as e:
            return error_response(e.message, e.status_code)
        return Response(
            {
                "message": (
                    apply_terms(f"受注 {sales_order.order_number} から {quantity_to_ship} 個の {sales_order.item} を出庫しました。")
                ),
            }
        )


class StockMovementViewSet(viewsets.ReadOnlyModelViewSet):
    """
    API endpoint that allows stock movements to be viewed.
    """

    serializer_class = StockMovementSerializer
    pagination_class = StandardResultsSetPagination
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        filters = Q()
        text_search_params = {
            "search_part_number": "part_number_rel__code__icontains",
            "search_warehouse": "warehouse_rel__warehouse_number__icontains",
            "search_reference_document": "reference_document__icontains",
            "search_description": "description__icontains",
            "search_operator": "operator__username__icontains",
            "search_location": "location__icontains",
            "search_purpose": "purpose_rel__code__icontains",
        }
        for param, field_lookup in text_search_params.items():
            value = self.request.query_params.get(param)
            if value:
                filters &= Q(**{field_lookup: value})

        search_movement_types = self.request.query_params.getlist("search_movement_type")
        if search_movement_types:
            filters &= Q(movement_type__in=search_movement_types)

        search_line = self.request.query_params.get("search_line")
        if search_line == "none":
            filters &= Q(line_rel__isnull=True)
        elif search_line:
            filters &= Q(line_rel__code=search_line)

        search_quantity = self.request.query_params.get("search_quantity")
        if search_quantity:
            try:
                filters &= Q(quantity=int(search_quantity))
            except ValueError:
                pass

        date_from = date_query_param(self.request, "search_movement_date_from")
        date_to = date_query_param(self.request, "search_movement_date_to")
        if date_from:
            filters &= Q(movement_date__date__gte=date_from)
        if date_to:
            filters &= Q(movement_date__date__lte=date_to)

        return (
            StockMovement.objects.filter(filters)
            .select_related("part_number_rel", "warehouse_rel", "purpose_rel", "line_rel", "operator")
            .order_by("-movement_date", "part_number_rel__code")
        )
