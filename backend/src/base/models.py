import uuid

from django.conf import settings
from django.db import models
from django.utils.translation import gettext_lazy as _

# 共通のデータ種別選択肢
DATA_TYPE_CHOICES = [
    ("item", _("品番マスター")),
    ("inventory", _("在庫")),
    ("supplier", _("サプライヤーマスター")),
    ("warehouse", _("倉庫マスター")),
    ("purchase_order", _("入庫予定")),
    ("sales_order", _("出庫予定")),
    ("goods_receipt", _("入庫実績")),
    ("production_plan", _("生産計画")),
    ("parts_used", _("使用部品")),
    ("base_setting", _("基本設定")),
    ("csv_column_mapping", _("CSV列マッピング")),
    ("model_display_setting", _("モデル項目表示設定")),
    ("qr_code_action", _("QRコードアクション")),
    ("stock_movement", _("入出庫履歴")),
    ("customer", _("顧客マスター")),
    ("work_center", _("ワークセンターマスター")),
    ("unit_cost", _("標準単価")),
    # モデルを持たない画面の列設定(表示設定のみ。CSVインポート対象外)
    ("production_allocation", _("生産計画の部品引当画面")),
    ("picking_pc", _("順立て・ピッキング画面(PC)")),
    ("picking_mobile", _("順立て・ピッキング画面(モバイル)")),
    ("goods_receipt_mobile", _("入庫処理画面(モバイル)")),
    ("goods_issue_mobile", _("完成品出庫画面(モバイル)")),
    ("location_transfer_mobile", _("棚番移動画面(モバイル)")),
]

# APIなどでモデル文字列とモデルクラスをマッピングするために使用
DATA_TYPE_MODEL_MAPPING = {
    "item": "master.Item",
    "inventory": "inventory.Inventory",
    "supplier": "master.Supplier",
    "warehouse": "master.Warehouse",
    "purchase_order": "inventory.PurchaseOrder",
    "sales_order": "inventory.SalesOrder",
    "goods_receipt": "inventory.Receipt",
    "production_plan": "production.ProductionPlan",
    "parts_used": "production.PartsUsed",
    "base_setting": "base.BaseSetting",
    "csv_column_mapping": "base.CsvColumnMapping",
    "model_display_setting": "base.ModelDisplaySetting",
    "qr_code_action": "base.QrCodeAction",
    "customer": "master.Customer",
    "work_center": "master.WorkCenter",
    "unit_cost": "master.UnitCost",
}


class BaseSetting(models.Model):
    """
    システム全体の設定を管理するキーバリューモデル。
    各設定は個別のレコードとして保存されます。
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(
        _("項目名"), max_length=255, unique=True, help_text=_("設定項目を一意に識別するキー（例: 'site_name'）。")
    )
    value = models.TextField(_("設定値"), blank=True, help_text=_("設定項目の値。"))
    is_active = models.BooleanField(_("有効"), default=True, help_text=_("この設定が現在有効であるかを示します。"))
    is_deleted = models.BooleanField(
        _("削除フラグ"), default=False, help_text=_("レコードが論理的に削除されているかを示します。")
    )
    created_at = models.DateTimeField(_("作成日時"), auto_now_add=True)
    updated_at = models.DateTimeField(_("更新日時"), auto_now=True)

    class Meta:
        verbose_name = _("基本設定")
        verbose_name_plural = _("基本設定")
        ordering = ["name"]

    def __str__(self):
        return self.name


class CsvColumnMapping(models.Model):
    """
    CSVインポート時の列名とモデルフィールドのマッピングを管理します。
    この設定はメモリにキャッシュして利用することを想定しています。
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    data_type = models.CharField(
        _("データ種別"),
        max_length=50,
        choices=DATA_TYPE_CHOICES,
        help_text=_("どのデータのインポート設定かを選択します。"),
    )
    csv_header = models.CharField(
        _("CSVヘッダー名"), max_length=255, help_text=_("CSVファイルで使用される列のヘッダー名です。")
    )
    model_field_name = models.CharField(
        _("モデルフィールド名"), max_length=255, help_text=_("対応するDjangoモデルのフィールド名です。")
    )
    order = models.PositiveIntegerField(
        _("表示順"),
        default=0,
        help_text=_("テンプレート生成や表示順を制御するための数値です。小さい順に表示されます。"),
    )
    is_update_key = models.BooleanField(
        _("上書きキー"), default=False, help_text=_("インポート時にこの列をキーとして既存データを検索し、更新します。")
    )
    is_active = models.BooleanField(
        _("有効"), default=True, help_text=_("このマッピングが現在有効であるかを示します。")
    )
    created_at = models.DateTimeField(_("作成日時"), auto_now_add=True)
    updated_at = models.DateTimeField(_("更新日時"), auto_now=True)

    class Meta:
        verbose_name = _("CSV列マッピング")
        verbose_name_plural = _("CSV列マッピング")
        ordering = ["data_type", "order", "csv_header"]
        unique_together = [["data_type", "csv_header"], ["data_type", "model_field_name"]]

    def __str__(self):
        return f"{self.get_data_type_display()}: {self.csv_header} -> {self.model_field_name}"


class ModelDisplaySetting(models.Model):
    """
    各モデルの管理画面での項目表示を管理します。
    表示項目、順序、検索・フィルタ設定ができます。
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    data_type = models.CharField(
        _("データ種別"),
        max_length=50,
        choices=DATA_TYPE_CHOICES,
        help_text=_("どのデータモデルの表示設定かを選択します。"),
    )
    display_name = models.CharField(
        _("カスタム表示名"),
        max_length=255,
        blank=True,
        help_text=_("一覧画面で表示されるカスタム名。空の場合はモデルのverbose_nameが使用されます。"),
    )
    model_field_name = models.CharField(
        _("モデルフィールド名"), max_length=255, help_text=_("対応するDjangoモデルのフィールド名です。")
    )
    display_order = models.PositiveIntegerField(
        _("表示順"), default=10, help_text=_("一覧画面での表示順を制御します。小さい順に表示されます。")
    )
    search_order = models.PositiveIntegerField(
        _("検索順"), default=10, help_text=_("検索項目としての表示順を制御します。小さい順に表示されます。")
    )
    is_list_display = models.BooleanField(
        _("一覧表示"), default=True, help_text=_("この項目を一覧画面に表示するかどうかを示します。")
    )
    is_search_field = models.BooleanField(
        _("検索対象"), default=False, help_text=_("この項目を管理画面の検索ボックスの対象にするかを示します。")
    )
    is_list_filter = models.BooleanField(
        _("フィルタ対象"), default=False, help_text=_("この項目を管理画面のフィルタサイドバーに表示するかを示します。")
    )
    created_at = models.DateTimeField(_("作成日時"), auto_now_add=True)
    updated_at = models.DateTimeField(_("更新日時"), auto_now=True)

    class Meta:
        verbose_name = _("モデル項目表示設定")
        verbose_name_plural = _("モデル項目表示設定")
        ordering = ["data_type", "display_order"]
        unique_together = [["data_type", "model_field_name"]]

    def __str__(self):
        return f"{self.get_data_type_display()}: {self.model_field_name}"


class QrCodeAction(models.Model):
    """
    QRコード読み取り後のアクションを定義するモデル。
    特定のパターンにマッチするQRコードが読み取られた際に、
    `action_name` で選択したアクションを実行します。

    アクションタイプ:
    - 正規表現で判定 (regex): `qr_code_pattern` にマッチした場合に `action_name` のアクションを実行します。
    """

    ACTION_TYPE_CHOICES = [
        ("regex", _("正規表現で判定")),
    ]

    ACTION_NAME_CHOICES = [
        ("update_search", _("検索欄に入力（パターンで抜き出した部分）")),
        ("mark_as_received", _("入庫としてマーク")),
        ("update_inventory", _("在庫更新")),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(
        _("アクション名"), max_length=100, unique=True, help_text=_("アクションを一意に識別する名前。")
    )
    description = models.TextField(_("説明"), blank=True, help_text=_("このアクションが何をするかの説明。"))
    action_type = models.CharField(
        _("アクションタイプ"),
        max_length=10,
        choices=ACTION_TYPE_CHOICES,
        default="regex",
        help_text=_("アクションをトリガーする条件のタイプを選択します。"),
    )
    qr_code_pattern = models.CharField(
        _("QRコードパターン"),
        max_length=255,
        blank=True,
        help_text=_(
            "アクションタイプが「正規表現で判定」の場合に、マッチング対象となる正規表現パターン。例: '^ITEM-.+'"
        ),
    )
    action_name = models.CharField(
        _("アクション名（内部用）"),
        max_length=50,
        choices=ACTION_NAME_CHOICES,
        default="mark_as_received",
        help_text=_("実行するアクションを選択します。"),
    )
    is_active = models.BooleanField(
        _("有効"), default=True, help_text=_("このアクションが現在有効であるかを示します。")
    )
    created_at = models.DateTimeField(_("作成日時"), auto_now_add=True)
    updated_at = models.DateTimeField(_("更新日時"), auto_now=True)

    class Meta:
        verbose_name = _("QRコードアクション")
        verbose_name_plural = _("QRコードアクション")
        ordering = ["name"]

    def __str__(self):
        return self.name


class AsyncTask(models.Model):
    """
    非同期タスクの状態を管理するモデル。
    Celeryタスクと連携し、進捗や結果を保存します。
    """

    STATUS_CHOICES = [
        ("PENDING", _("待機中")),
        ("STARTED", _("実行中")),
        ("SUCCESS", _("成功")),
        ("FAILURE", _("失敗")),
        ("REVOKED", _("キャンセル済み")),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task_id = models.CharField(_("タスクID"), max_length=255, unique=True)
    task_name = models.CharField(_("タスク名"), max_length=255, blank=True)
    status = models.CharField(_("ステータス"), max_length=50, choices=STATUS_CHOICES, default="PENDING")
    progress = models.PositiveIntegerField(_("進捗"), default=0)
    total = models.PositiveIntegerField(_("総数"), default=100)
    result = models.JSONField(_("結果"), null=True, blank=True)
    # タスクを開始したユーザー(進捗の確認・キャンセルは本人と管理者だけに許す)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, verbose_name=_("実行者")
    )
    # 取込中の一時ファイル。キャンセルでタスクを強制終了すると後始末が走らないため、キャンセル時に消せるよう控える
    file_path = models.CharField(_("一時ファイル"), max_length=500, blank=True)
    created_at = models.DateTimeField(_("作成日時"), auto_now_add=True)
    updated_at = models.DateTimeField(_("更新日時"), auto_now=True)

    class Meta:
        verbose_name = _("非同期タスク")
        verbose_name_plural = _("非同期タスク")
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.task_name} ({self.task_id}) - {self.get_status_display()}"
