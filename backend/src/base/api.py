import csv
import io
import logging
import os
import re
import uuid

import django_filters
from django.apps import apps
from django.conf import settings
from django.core.files.storage import FileSystemStorage
from django.db import IntegrityError, transaction
from django.http import HttpResponse
from django_filters.rest_framework import DjangoFilterBackend
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from security.audit import log_event
from security.models import AccessLog

from . import feature_settings
from .csv_io import build_export_csv, format_export_value
from .model_utils import CSV_IMPORT_FK_ALIASES, fk_alias_name
from .models import DATA_TYPE_MODEL_MAPPING as CSV_DATA_TYPE_MODELS
from .models import AsyncTask, CsvColumnMapping, ModelDisplaySetting, QrCodeAction
from .permissions import IsAuthenticatedReadOrAdminWrite
from .responses import VALIDATION_ERROR_MESSAGE, error_response
from .serializers import CsvColumnMappingSerializer, ModelDisplaySettingSerializer, QrCodeActionSerializer
from .tasks import IMPORT_DISABLED_DATA_TYPES, PROTECTED_IMPORT_FIELDS, import_csv_task
from .viewsets import IntegrityErrorAsBadRequestMixin

logger = logging.getLogger(__name__)

# モデル項目表示設定・CSV列マッピング・項目一覧の対象。models.DATA_TYPE_MODEL_MAPPING(CSV取込の対象)に、
# 取込対象外の入出庫履歴を加えたもの。二重定義すると顧客・ワークセンター・標準単価のような追加漏れが起きるため、共通の定義から作る。
DATA_TYPE_MODEL_MAPPING = {**CSV_DATA_TYPE_MODELS, "stock_movement": "inventory.StockMovement"}


class AppInfoView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request, *args, **kwargs):
        return Response(
            {
                "version": settings.VERSION,
            }
        )


class FeatureOptionsView(APIView):
    """
    機能のON/OFF設定。参照はログインユーザー全員、変更は管理者のみ。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    @staticmethod
    def _current():
        return {name: feature_settings.get_feature_flag(name) for name in feature_settings.FEATURE_DEFAULTS}

    def get(self, request, *args, **kwargs):
        return Response(self._current())

    def put(self, request, *args, **kwargs):
        # 途中の項目が不正でも先の項目だけ保存されないよう、すべて検証してから保存する
        updates = {}
        for name in feature_settings.FEATURE_DEFAULTS:
            if name in request.data:
                value = request.data[name]
                if not isinstance(value, bool):
                    return error_response(f"{name} は true / false で指定してください。")
                updates[name] = value
        for name, value in updates.items():
            feature_settings.set_feature_flag(name, value)
            log_event(
                AccessLog.EventType.SETTINGS_CHANGED,
                request,
                detail={"setting": "feature_option", "operation": "update", "name": name, "value": value},
            )
        return Response(self._current())


class ChildPlanModeView(APIView):
    """
    生産計画で中間品の子計画(小計画)を作るかの設定: create(作る) / expand(作らない) / per_plan(計画ごとに選ぶ)。
    参照はログインユーザー全員、変更は管理者のみ。変更は新しく作る計画から適用する。
    ただし expand に変えたときは、既存の未着手の計画も展開に切り替える(引当や着手済みの子計画があるものは除く)。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    @staticmethod
    def _current():
        return {"mode": feature_settings.get_child_plan_mode()}

    def get(self, request, *args, **kwargs):
        return Response(self._current())

    def put(self, request, *args, **kwargs):
        mode = request.data.get("mode")
        choices = feature_settings.CHILD_PLAN_MODE_CHOICES
        if not isinstance(mode, str) or mode not in choices:
            return error_response(f"mode は {', '.join(choices)} のいずれかで指定してください。")
        feature_settings.set_child_plan_mode(mode)
        converted = []
        if mode == "expand":
            from production.services.intermediates import convert_unstarted_plans_to_expand

            converted = convert_unstarted_plans_to_expand()
        log_event(
            AccessLog.EventType.SETTINGS_CHANGED,
            request,
            detail={
                "setting": "child_plan_mode",
                "operation": "update",
                "value": mode,
                "converted_plans": len(converted),
            },
        )
        return Response({**self._current(), "converted_plan_count": len(converted)})


class ReceiptLocationCheckView(APIView):
    """
    スマホの入庫画面で入庫を押した後の処理: none(そのまま入庫) / strict(棚QRが一致したときだけ入庫) /
    warn(棚QRが一致しなければ警告。そのまま入庫も可)。参照はログインユーザー全員、変更は管理者のみ。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    @staticmethod
    def _current():
        return {"mode": feature_settings.get_receipt_location_check_mode()}

    def get(self, request, *args, **kwargs):
        return Response(self._current())

    def put(self, request, *args, **kwargs):
        mode = request.data.get("mode")
        choices = feature_settings.RECEIPT_LOCATION_CHECK_CHOICES
        if not isinstance(mode, str) or mode not in choices:
            return error_response(f"mode は {', '.join(choices)} のいずれかで指定してください。")
        feature_settings.set_receipt_location_check_mode(mode)
        log_event(
            AccessLog.EventType.SETTINGS_CHANGED,
            request,
            detail={"setting": "receipt_location_check_mode", "operation": "update", "value": mode},
        )
        return Response(self._current())


class ScheduleDateDefaultsView(APIView):
    """
    入庫予定・出庫予定の期間フィルタの初期値(今日からの相対日数。null=指定なし)。
    参照はログインユーザー全員、変更は管理者のみ。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    @staticmethod
    def _current():
        return {name: feature_settings.get_schedule_date_offset(name) for name in feature_settings.SCHEDULE_DATE_OFFSET_NAMES}

    def get(self, request, *args, **kwargs):
        return Response(self._current())

    def put(self, request, *args, **kwargs):
        limit = feature_settings.SCHEDULE_DATE_OFFSET_LIMIT
        updates = {}
        for name in feature_settings.SCHEDULE_DATE_OFFSET_NAMES:
            if name not in request.data:
                continue
            value = request.data[name]
            if value is not None and (isinstance(value, bool) or not isinstance(value, int) or abs(value) > limit):
                return error_response(f"{name} は整数(±{limit}以内)または null で指定してください。")
            updates[name] = value
        from_days = updates.get(feature_settings.SCHEDULE_DATE_FROM_OFFSET, self._current()[feature_settings.SCHEDULE_DATE_FROM_OFFSET])
        to_days = updates.get(feature_settings.SCHEDULE_DATE_TO_OFFSET, self._current()[feature_settings.SCHEDULE_DATE_TO_OFFSET])
        if from_days is not None and to_days is not None and from_days > to_days:
            return error_response("開始日の相対日数は終了日の相対日数以下にしてください。")
        for name, value in updates.items():
            feature_settings.set_schedule_date_offset(name, value)
            log_event(
                AccessLog.EventType.SETTINGS_CHANGED,
                request,
                detail={"setting": "schedule_date_default", "operation": "update", "name": name, "value": value},
            )
        return Response(self._current())


class PickingSearchFieldsView(APIView):
    """
    スマホのピッキング画面のキーワード検索で対象にする項目。
    参照はログインユーザー全員、変更は管理者のみ。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    @staticmethod
    def _current():
        return {"fields": feature_settings.get_picking_search_fields()}

    def get(self, request, *args, **kwargs):
        return Response(self._current())

    def put(self, request, *args, **kwargs):
        fields = request.data.get("fields")
        choices = feature_settings.PICKING_SEARCH_FIELD_CHOICES
        if not isinstance(fields, list) or any(not isinstance(f, str) or f not in choices for f in fields):
            return error_response(f"fields は {', '.join(choices)} から選んだ配列で指定してください。")
        feature_settings.set_picking_search_fields(fields)
        log_event(
            AccessLog.EventType.SETTINGS_CHANGED,
            request,
            detail={"setting": "picking_search_fields", "operation": "update", "value": self._current()["fields"]},
        )
        return Response(self._current())


class WorkflowVisibilityView(APIView):
    """
    トップ画面の業務フローの表示設定(表示・グレー表示・非表示)。システム全体で共通にするためサーバーに保存する。
    参照はログインユーザー全員、変更は管理者のみ。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    def get(self, request, *args, **kwargs):
        return Response(feature_settings.get_workflow_visibility())

    def put(self, request, *args, **kwargs):
        if not isinstance(request.data, dict):
            return error_response("フローごとの表示設定をオブジェクトで指定してください。")
        updates = {}
        for flow in feature_settings.WORKFLOW_FLOWS:
            if flow not in request.data:
                continue
            if request.data[flow] not in feature_settings.WORKFLOW_VISIBILITY_CHOICES:
                return error_response(f"{flow} は visible / grayed / hidden のいずれかで指定してください。")
            updates[flow] = request.data[flow]
        current = feature_settings.set_workflow_visibility(updates)
        log_event(
            AccessLog.EventType.SETTINGS_CHANGED,
            request,
            detail={"setting": "workflow_visibility", "operation": "update", "values": current},
        )
        return Response(current)


class MobileMenuView(APIView):
    """
    スマホ画面のメニュー(ホームとメニューパネル)に出す機能の表示・並び順。
    参照はログインユーザー全員、変更は管理者のみ。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    def get(self, request, *args, **kwargs):
        return Response({"items": feature_settings.get_mobile_menu()})

    def put(self, request, *args, **kwargs):
        items = request.data.get("items") if isinstance(request.data, dict) else None
        valid = isinstance(items, list) and all(
            isinstance(item, dict)
            and item.get("key") in feature_settings.MOBILE_MENU_KEYS
            and isinstance(item.get("visible"), bool)
            for item in items
        )
        if not valid or len({item["key"] for item in items}) != len(items):
            return error_response("items は {key, visible} の一覧で、重複のないメニュー項目を指定してください。")
        current = feature_settings.set_mobile_menu(items)
        log_event(
            AccessLog.EventType.SETTINGS_CHANGED,
            request,
            detail={"setting": "mobile_menu", "operation": "update", "values": current},
        )
        return Response({"items": current})


class TerminologyView(APIView):
    """
    画面・メッセージで使う用語の呼び方(part=部品 / picking=ピッキング / issue=出庫)。
    参照はログインユーザー全員、変更は管理者のみ。
    """

    permission_classes = [IsAuthenticatedReadOrAdminWrite]

    def get(self, request, *args, **kwargs):
        return Response(feature_settings.get_terms())

    def put(self, request, *args, **kwargs):
        limit = feature_settings.TERM_MAX_LENGTH
        updates = {}
        for key in feature_settings.TERMS:
            if key not in request.data:
                continue
            value = request.data[key]
            if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
                return error_response(f"{key} は1〜{limit}文字の文字列で指定してください。")
            updates[key] = value.strip()
        if not updates:
            return error_response("変更する用語(part / picking / issue)を指定してください。")
        for key, value in updates.items():
            feature_settings.set_term(key, value)
            log_event(
                AccessLog.EventType.SETTINGS_CHANGED,
                request,
                detail={"setting": "terminology", "operation": "update", "name": key, "value": value},
            )
        return Response(feature_settings.get_terms())


class HealthCheckView(APIView):
    permission_classes = [permissions.AllowAny]

    def get(self, request, *args, **kwargs):
        return Response({"status": "ok"}, status=status.HTTP_200_OK)


# 対応するモデルを持たない画面(部品引当・ピッキング画面・モバイルの一覧カード)の項目設定
SCREEN_ONLY_DATA_TYPES = (
    "production_allocation",
    "picking_pc",
    "picking_mobile",
    "goods_receipt_mobile",
    "goods_issue_mobile",
    "location_transfer_mobile",
)


class ModelDisplaySettingFilter(django_filters.FilterSet):
    data_type = django_filters.ChoiceFilter(
        choices=[(k, k) for k in [*DATA_TYPE_MODEL_MAPPING.keys(), *SCREEN_ONLY_DATA_TYPES]]
    )

    class Meta:
        model = ModelDisplaySetting
        fields = ["data_type"]


class CsvColumnMappingFilter(django_filters.FilterSet):
    data_type = django_filters.ChoiceFilter(choices=[(k, k) for k in DATA_TYPE_MODEL_MAPPING.keys()])

    class Meta:
        model = CsvColumnMapping
        fields = ["data_type"]


def _csv_fk_field_name(data_type, field):
    """
    CSVマッピングで選べる外部キーの項目名。参照先のコード(<フィールド名>_id)で取り込む。
    用途・ラインは別名(CSV_IMPORT_FK_ALIASES)で、業務処理と連動する外部キー(統合先・親計画など)は対象外。
    マッピング画面の項目一覧に無い外部キーは保存時に消えてしまうため、取り込める外部キーはすべて返す。
    """
    if not field.many_to_one:
        return None
    if field.name in CSV_IMPORT_FK_ALIASES.get(data_type, {}).values():
        return None
    if field.name in PROTECTED_IMPORT_FIELDS.get(data_type, set()):
        return None
    return field.attname


class ModelFieldsView(APIView):
    """
    指定されたデータ種別に対応するモデルのフィールド定義を返すAPIビュー。
    """

    permission_classes = [permissions.IsAdminUser]

    def get(self, request, *args, **kwargs):
        data_type = request.query_params.get("data_type")
        model_string = DATA_TYPE_MODEL_MAPPING.get(data_type)

        if not model_string:
            return error_response(f"Invalid data_type: {data_type}")

        try:
            app_label, model_name = model_string.split(".")
            model = apps.get_model(app_label=app_label, model_name=model_name)
        except (LookupError, ValueError):
            return error_response(f"Model {model_string} not found.", status.HTTP_404_NOT_FOUND)

        # 外部キーは既定では参照先のコードを表す <フィールド名>_id で返す(CSVマッピング用)。
        # include_relations=true の場合は、別名を持つ外部キー(仕入先・品番・倉庫等)を
        # APIの項目名と同じ別名で返す(一覧画面の表示設定用)。
        include_relations = request.query_params.get("include_relations") == "true"

        fields_data = []
        for field in model._meta.get_fields():
            if not hasattr(field, "attname") or field.auto_created:
                continue

            name = field.name
            if field.is_relation:
                if include_relations:
                    name = fk_alias_name(model, field)
                else:
                    name = _csv_fk_field_name(data_type, field)
                if name is None:
                    continue

            default_value = field.get_default()
            if callable(default_value):
                default_value = "動的デフォルト値"

            fields_data.append(
                {
                    "name": name,
                    "verbose_name": str(field.verbose_name),
                    "field_type": field.get_internal_type(),
                    "is_required": not field.blank,
                    "default_value": str(default_value) if default_value is not None else None,
                    "help_text": str(field.help_text),
                }
            )
        if not include_relations:
            # CSVマッピングで選べる外部キー項目(用途コード)を、別名で追加する
            for alias, fk_name in CSV_IMPORT_FK_ALIASES.get(data_type, {}).items():
                fk_field = model._meta.get_field(fk_name)
                fields_data.append(
                    {
                        "name": alias,
                        "verbose_name": str(fk_field.verbose_name),
                        "field_type": "CharField",
                        "is_required": False,
                        "default_value": None,
                        "help_text": "用途マスタの用途コード(空欄は汎用)" if fk_name == "purpose_rel" else "ワークセンターマスタのコード(出庫先ライン。空欄は未指定)",
                    }
                )
        return Response(fields_data)


class AuditSettingsChangeMixin:
    """設定系の ViewSet で、登録・更新・削除を監査ログ(設定変更)に記録する。"""

    # 監査ログに残す設定の種類
    audit_setting_name = ""

    def _log_setting_change(self, operation, pk, name):
        log_event(
            AccessLog.EventType.SETTINGS_CHANGED,
            self.request,
            detail={"setting": self.audit_setting_name, "operation": operation, "id": str(pk), "name": name},
        )

    def perform_create(self, serializer):
        super().perform_create(serializer)
        self._log_setting_change("create", serializer.instance.pk, str(serializer.instance))

    def perform_update(self, serializer):
        super().perform_update(serializer)
        self._log_setting_change("update", serializer.instance.pk, str(serializer.instance))

    def perform_destroy(self, instance):
        pk, name = instance.pk, str(instance)
        super().perform_destroy(instance)
        self._log_setting_change("delete", pk, name)


class BulkReplaceByDataTypeMixin:
    """
    設定(CSVマッピング・表示設定)をデータ種別ごとに一括で置き換える bulk-save の共通処理。
    送られた行を検証し、すべて正しければデータ種別の既存の設定を消して作り直す(1件でも誤りがあれば何も変えない)。
    """

    #: 一括保存の成功メッセージの「〜を保存しました」に入る設定の名前
    bulk_save_label = "設定"

    def include_in_bulk_save(self, data):
        """保存の対象にする行か(対象外の行は検証もしない)。"""
        return True

    def bulk_replace(self, request):
        data_type = request.query_params.get("data_type")
        if not data_type:
            return error_response('Query parameter "data_type" is required.')
        rows = request.data
        if not isinstance(rows, list):
            return error_response("Request body must be a list of setting objects.")

        model = self.get_serializer().Meta.model
        objects_to_create = []
        validation_errors = {}
        for index, data in enumerate(rows):
            if not isinstance(data, dict):
                validation_errors[f"index {index}"] = ["設定はオブジェクトで指定してください。"]
                continue
            if not self.include_in_bulk_save(data):
                continue
            data["data_type"] = data_type
            serializer = self.get_serializer(data=data)
            if serializer.is_valid():
                objects_to_create.append(model(**serializer.validated_data))
            else:
                validation_errors[data.get("model_field_name") or f"index {index}"] = serializer.errors
        if validation_errors:
            return error_response(VALIDATION_ERROR_MESSAGE, errors=validation_errors)

        try:
            with transaction.atomic():
                model.objects.filter(data_type=data_type).delete()
                model.objects.bulk_create(objects_to_create)
        except IntegrityError:
            return error_response("同じ項目が重複して指定されています。")
        log_event(
            AccessLog.EventType.SETTINGS_CHANGED,
            request,
            detail={
                "setting": self.audit_setting_name,
                "operation": "bulk_save",
                "data_type": data_type,
                "count": len(objects_to_create),
            },
        )
        return Response({"message": f"{data_type} の{self.bulk_save_label}を保存しました。"}, status=status.HTTP_200_OK)


class CsvColumnMappingViewSet(
    AuditSettingsChangeMixin, BulkReplaceByDataTypeMixin, IntegrityErrorAsBadRequestMixin, viewsets.ModelViewSet
):
    """
    CSV列マッピング設定を管理するためのAPIビューセット。
    """

    queryset = CsvColumnMapping.objects.all().order_by("order")
    serializer_class = CsvColumnMappingSerializer
    audit_setting_name = "csv_column_mapping"
    permission_classes = [permissions.IsAdminUser]
    filter_backends = [DjangoFilterBackend]
    filterset_class = CsvColumnMappingFilter

    def get_permissions(self):
        """
        アクションに応じてパーミッションを動的に設定する。
        'csv_template'アクションは認証済みユーザーなら誰でもアクセス可能とする。
        """
        if self.action in ["csv_template", "csv_export", "import_csv", "get_task_status", "cancel_task"]:
            return [permissions.IsAuthenticated()]
        return super().get_permissions()

    # 管理者専用の設定データ。CSVの書き出し・取り込みは管理者のみ可能とする(一般ユーザーが設定を閲覧・改ざんできないように)
    ADMIN_ONLY_CSV_DATA_TYPES = {"base_setting", "csv_column_mapping", "model_display_setting", "qr_code_action"}

    def _forbid_admin_only_csv(self, request, data_type):
        if data_type in self.ADMIN_ONLY_CSV_DATA_TYPES and not request.user.is_staff:
            return error_response("このデータ種別のCSV操作は管理者のみ可能です。", status.HTTP_403_FORBIDDEN)
        return None

    @action(detail=False, methods=["get"], url_path="csv-template")
    def csv_template(self, request, *args, **kwargs):
        """
        指定されたデータ種別のCSVテンプレートを生成して返す。
        アクティブなマッピングのCSVヘッダーをBOM付きUTF-8のCSV形式で出力します。
        """
        data_type = request.query_params.get("data_type")
        if not data_type:
            return error_response('Query parameter "data_type" is required.')

        if not re.fullmatch(r"[A-Za-z0-9_]+", data_type):
            return error_response("data_type が不正です。")

        mappings = CsvColumnMapping.objects.filter(data_type=data_type, is_active=True).order_by("order")

        headers = [mapping.csv_header for mapping in mappings]

        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(headers)

        # BOM (Byte Order Mark) を追加してExcelでの文字化けを防ぐ
        csv_data = b"\xef\xbb\xbf" + output.getvalue().encode("utf-8")

        response = HttpResponse(csv_data, content_type="text/csv; charset=utf-8-sig")
        response["Content-Disposition"] = f'attachment; filename="{data_type}_template.csv"'
        return response

    @action(detail=False, methods=["get"], url_path="csv-export")
    def csv_export(self, request, *args, **kwargs):
        """
        指定されたデータ種別の既存データをCSVで書き出す。
        列はテンプレートCSVと同じ(有効なマッピングの順)で、そのまま編集して取り込み直せる。
        取り込みは上書きキーで照合するため、変更したい行・列だけを残して取り込む部分修正もできる。
        """
        data_type = request.query_params.get("data_type")
        if not data_type:
            return error_response('Query parameter "data_type" is required.')

        forbidden = self._forbid_admin_only_csv(request, data_type)
        if forbidden:
            return forbidden
        model_string = CSV_DATA_TYPE_MODELS.get(data_type)
        if not model_string:
            return error_response(f'"{data_type}" は書き出し対象外のデータ種別です。')
        mappings = list(CsvColumnMapping.objects.filter(data_type=data_type, is_active=True).order_by("order"))
        if not mappings:
            return error_response(f'"{data_type}" に有効なCSVマッピング設定がありません。')

        model = apps.get_model(*model_string.split("."))
        queryset = model.objects.order_by("pk")
        if data_type == "sales_order":
            # 生産計画の引当に連動する内部受注(INT-)は取り込めないため、書き出しにも含めない
            queryset = queryset.exclude(order_number__startswith=model.INTERNAL_ORDER_PREFIX)
        # 外部キーの別名(用途コード等)は getattr で値(コード)を取れる。存在しない項目は空欄にする。
        rows = (
            [format_export_value(getattr(obj, m.model_field_name, None)) for m in mappings]
            for obj in queryset.iterator()
        )
        csv_data = build_export_csv(rows, [m.csv_header for m in mappings])

        response = HttpResponse(csv_data, content_type="text/csv; charset=utf-8-sig")
        response["Content-Disposition"] = f'attachment; filename="{data_type}_export.csv"'
        return response

    @action(detail=False, methods=["post"], url_path="import-csv")
    def import_csv(self, request, *args, **kwargs):
        data_type = request.query_params.get("data_type")
        if not data_type:
            return error_response('Query parameter "data_type" is required.')

        forbidden = self._forbid_admin_only_csv(request, data_type)
        if forbidden:
            return forbidden

        if data_type in IMPORT_DISABLED_DATA_TYPES:
            return error_response(IMPORT_DISABLED_DATA_TYPES[data_type])

        csv_file = request.FILES.get("csv_file")
        if not csv_file:
            return error_response("CSVファイルが見つかりません。")

        # 一時ファイルに保存
        fs = FileSystemStorage(location=os.path.join(settings.BASE_DIR, "temp_csv_uploads"))
        filename = fs.save(f"{uuid.uuid4()}.csv", csv_file)
        file_path = fs.path(filename)

        # タスク情報を先にDBへ保存してから非同期タスクを開始する
        # (ワーカーが先に動き出すとAsyncTaskが見つからず状態を記録できないため)
        task_id = str(uuid.uuid4())
        AsyncTask.objects.create(
            task_id=task_id,
            task_name=f"CSV Import: {data_type}",
            status="PENDING",
            created_by=request.user,
            file_path=str(file_path),
        )
        import_csv_task.apply_async(args=(data_type, file_path), task_id=task_id)
        log_event(
            AccessLog.EventType.CSV_IMPORTED,
            request,
            detail={"data_type": data_type, "task_id": task_id, "file_name": csv_file.name, "size": csv_file.size},
        )

        return Response({"status": "processing", "task_id": task_id}, status=status.HTTP_202_ACCEPTED)

    @action(detail=True, methods=["get"], url_path="csv-import-status")
    @staticmethod
    def _own_task(request, pk):
        """タスクを返す。他のユーザーが開始したタスクは、管理者以外には見つからないものとして扱う。"""
        task = AsyncTask.objects.get(task_id=pk)
        if not request.user.is_staff and task.created_by_id not in (None, request.user.pk):
            raise AsyncTask.DoesNotExist
        return task

    def get_task_status(self, request, pk=None):
        try:
            task = self._own_task(request, pk)
            response_data = {
                "task_id": task.task_id,
                "status": task.status,
                "progress": task.progress,
                "total": task.total,
                "result": task.result,
            }
            return Response(response_data)
        except AsyncTask.DoesNotExist:
            return error_response("タスクが見つかりません。", status.HTTP_404_NOT_FOUND)

    @action(detail=True, methods=["post"], url_path="csv-import-cancel")
    def cancel_task(self, request, pk=None):
        try:
            task = self._own_task(request, pk)
            if task.status in ["PENDING", "STARTED"]:
                import_csv_task.AsyncResult(task.task_id).revoke(terminate=True)
                task.status = "REVOKED"
                task.save()
                # 強制終了したタスクは一時ファイルを消さないため、ここで消す
                if task.file_path and os.path.exists(task.file_path):
                    try:
                        os.remove(task.file_path)
                    except OSError:
                        logger.warning("CSV取込の一時ファイルを削除できませんでした: %s", task.file_path)
                log_event(
                    AccessLog.EventType.CSV_IMPORT_CANCELLED,
                    request,
                    detail={"task_id": task.task_id, "task_name": task.task_name},
                )
                return Response({"message": "タスクのキャンセルをリクエストしました。"})
            else:
                return error_response("このタスクはすでに完了またはキャンセルされています。")
        except AsyncTask.DoesNotExist:
            return error_response("タスクが見つかりません。", status.HTTP_404_NOT_FOUND)

    @action(detail=False, methods=["post"], url_path="bulk-save")
    def bulk_save(self, request, *args, **kwargs):
        """指定されたデータ種別のマッピング設定を一括で保存（上書き）する。"""
        return self.bulk_replace(request)

    # 有効で、CSVの列名が入っている行だけを保存する
    bulk_save_label = "マッピング"

    def include_in_bulk_save(self, data):
        return bool(data.get("is_active")) and bool((data.get("csv_header") or "").strip())


# 安全に実行可能なアクション関数を定義
def action_update_search(qr_data, match=None):
    keyword = qr_data
    if match is not None:
        keyword = next((g for g in match.groups() if g), None) if match.re.groups else None
        keyword = keyword or match.group(0) or qr_data
    return {"action": "update_search", "updateSearch": keyword}


def action_mark_as_received(qr_data, match=None):
    """入庫としてマーク（仮実装）"""
    return {"status": "received", "data": qr_data}


def action_update_inventory(qr_data, match=None):
    """在庫更新（仮実装）"""
    return {"status": "updated", "data": qr_data}


# アクション名と関数のマッピング
REGISTERED_ACTIONS = {
    "update_search": action_update_search,
    "mark_as_received": action_mark_as_received,
    "update_inventory": action_update_inventory,
}


class QrCodeActionViewSet(AuditSettingsChangeMixin, viewsets.ModelViewSet):
    """
    QRコードアクションを管理するためのAPIビューセット。
    """

    queryset = QrCodeAction.objects.all().order_by("name")
    serializer_class = QrCodeActionSerializer
    audit_setting_name = "qr_code_action"
    permission_classes = [permissions.IsAdminUser]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ["is_active"]

    @action(detail=False, methods=["post"], url_path="execute", permission_classes=[permissions.IsAuthenticated])
    def execute_action(self, request, *args, **kwargs):
        """
        QRコードのデータを受け取り、マッチするアクションを実行する。
        """
        qr_data = request.data.get("qr_data")
        if not qr_data:
            return error_response("qr_data is required.")

        # アクティブなアクションを取得
        actions = QrCodeAction.objects.filter(is_active=True)

        for action_obj in actions:
            # 正規表現による判定
            if action_obj.action_type == "regex" and action_obj.qr_code_pattern:
                try:
                    matched = re.match(action_obj.qr_code_pattern, str(qr_data))
                except re.error:
                    # 登録済みのパターンが不正でも他のアクションの判定は継続する
                    logger.warning("QRコードアクション '%s' の正規表現が不正です。", action_obj.name)
                    continue
                if matched:
                    # 登録済みのアクションを取得して実行
                    action_func = REGISTERED_ACTIONS.get(action_obj.action_name)
                    if action_func:
                        # 実行時の想定外例外は共通の例外ハンドラがログ出力して500を返す
                        result = action_func(qr_data, matched)
                        return Response({"action_name": action_obj.name, "result": result})

        return error_response("No matching action found for the given QR data.", status.HTTP_404_NOT_FOUND)


class ModelDisplaySettingViewSet(
    AuditSettingsChangeMixin, BulkReplaceByDataTypeMixin, IntegrityErrorAsBadRequestMixin, viewsets.ModelViewSet
):
    """
    モデル項目表示設定を管理するためのAPIビューセット。
    """

    queryset = ModelDisplaySetting.objects.all().order_by("display_order")
    serializer_class = ModelDisplaySettingSerializer
    audit_setting_name = "model_display_setting"
    permission_classes = [permissions.IsAdminUser]
    filter_backends = [DjangoFilterBackend]
    filterset_class = ModelDisplaySettingFilter

    def get_permissions(self):
        """
        一覧画面が表示列・検索項目を決めるために参照するため、参照は認証済みユーザーなら
        誰でも可能とする(設定の変更は管理者のみ)。
        """
        if self.action in ["list", "retrieve"]:
            return [permissions.IsAuthenticated()]
        return super().get_permissions()

    @action(detail=False, methods=["post"], url_path="bulk-save")
    def bulk_save(self, request, *args, **kwargs):
        """指定されたデータ種別の表示設定を一括で保存（上書き）する。"""
        return self.bulk_replace(request)

    bulk_save_label = "表示設定"
