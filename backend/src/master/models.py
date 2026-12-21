from django.db import models
from uuid6 import uuid7

from base.model_utils import fk_id_alias


# 品番マスター
class Item(models.Model):
    ITEM_TYPE_CHOICES = [
        ("product", "Product"),  # 製品
        ("material", "Material"),  # 材料
        ("intermediate", "Intermediate"),  # 中間品(自身の生産計画で作り、上位の製品の部品として使う)
    ]
    # 生産計画で作れる品目(BOMの親になれる品目)と、部品として使える品目(BOMの子になれる品目)
    PRODUCIBLE_TYPES = ("product", "intermediate")
    CONSUMABLE_TYPES = ("material", "intermediate")
    PROVISION_TYPE_CHOICES = [
        ("paid", "有償支給"),
        ("free", "無償支給"),
        ("none", "支給なし"),
    ]

    name = models.CharField(max_length=255)  # 名称(外部システムの品名に合わせるため重複を許す)
    code = models.CharField(max_length=50, unique=True)  # 製品/材料コード
    item_type = models.CharField(max_length=20, choices=ITEM_TYPE_CHOICES)  # 製品 / 材料 / 中間品
    description = models.TextField(blank=True, null=True)  # 説明
    unit = models.CharField(max_length=10, default="kg")  # 単位 (例: kg, 個)
    # デフォルト入庫倉庫。倉庫マスターを参照する(存在しない倉庫を登録できないように)。
    default_warehouse_rel = models.ForeignKey(
        "Warehouse",
        to_field="warehouse_number",
        db_column="default_warehouse",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="default_items",
        verbose_name="デフォルト入庫倉庫",
    )
    default_warehouse = fk_id_alias("default_warehouse_rel")
    default_location = models.CharField(
        max_length=255, blank=True, null=True, verbose_name="デフォルト入庫棚番"
    )  # デフォルト入庫棚番
    provision_type = models.CharField(
        max_length=10,
        choices=PROVISION_TYPE_CHOICES,
        default="none",  # デフォルト値を「支給なし」に設定
        blank=True,
        null=True,
        verbose_name="支給種別",
    )  # 有償支給、無償支給等
    lead_time_days = models.PositiveIntegerField(
        default=0, verbose_name="調達リードタイム（日）"
    )  # 発注・支給依頼から入庫までにかかる日数
    created_at = models.DateTimeField(auto_now_add=True)  # 登録日時

    def __str__(self):
        return f"{self.name} ({self.get_item_type_display()})"


# サプライヤーマスター

    class Meta:
        verbose_name = "品番"
        verbose_name_plural = "品番"

    @property
    def default_locations(self):
        """
        デフォルト入庫場所の一覧(先頭が主=default_warehouse/default_location、続いて追加登録分)。
        [{"warehouse": 倉庫番号または"", "location": 棚番}, ...]。棚番の無い主は含めない。
        追加登録分は prefetch_related("extra_default_locations") 済みなら追加のクエリを出さない。
        """
        result = []
        if self.default_location:
            result.append({"warehouse": self.default_warehouse or "", "location": self.default_location})
        for extra in self.extra_default_locations.all():
            result.append({"warehouse": extra.warehouse_rel_id or "", "location": extra.location})
        return result


class ItemDefaultLocation(models.Model):
    """
    品番の追加のデフォルト入庫場所(倉庫+棚番)。主(Item.default_warehouse/default_location)に加えて
    複数の入庫場所を登録するための子テーブル。入庫時はこれらと主のどれにでも入庫できる。
    """

    item = models.ForeignKey(Item, on_delete=models.CASCADE, related_name="extra_default_locations")
    warehouse_rel = models.ForeignKey(
        "Warehouse",
        to_field="warehouse_number",
        db_column="warehouse",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="extra_default_items",
        verbose_name="入庫倉庫",
    )
    location = models.CharField(max_length=255, verbose_name="入庫棚番")
    sort_order = models.PositiveIntegerField(default=0, verbose_name="表示順")

    class Meta:
        verbose_name = "品番の追加デフォルト入庫場所"
        verbose_name_plural = "品番の追加デフォルト入庫場所"
        ordering = ["sort_order", "id"]
        constraints = [
            models.UniqueConstraint(fields=["item", "warehouse_rel", "location"], name="unique_item_default_location"),
        ]

    def __str__(self):
        return f"{self.item.code}: {self.warehouse_rel_id or '-'} / {self.location}"


class Supplier(models.Model):
    supplier_number = models.CharField(max_length=50, unique=True, verbose_name="サプライヤー番号")  # 新規追加
    name = models.CharField(
        max_length=255, verbose_name="サプライヤー名"
    )  # unique=True を削除 (サプライヤー番号を主キーとするため)
    contact_person = models.CharField(max_length=255, blank=True, null=True)  # 担当者名
    phone = models.CharField(max_length=50, blank=True, null=True)  # 電話番号
    email = models.EmailField(blank=True, null=True)  # メールアドレス
    address = models.TextField(blank=True, null=True)  # 住所
    created_at = models.DateTimeField(auto_now_add=True)  # 登録日時

    def __str__(self):
        return f"{self.supplier_number} - {self.name}"


# 倉庫マスター

    class Meta:
        verbose_name = "サプライヤー"
        verbose_name_plural = "サプライヤー"


class Warehouse(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7 を使用
    warehouse_number = models.CharField(max_length=50, unique=True)  # 倉庫番号（ユニーク）
    name = models.CharField(max_length=255)  # 倉庫名
    location = models.CharField(max_length=255, blank=True, null=True)  # 住所や場所情報
    layout_cols = models.PositiveIntegerField(default=20, verbose_name="レイアウト列数")  # マップの列数
    layout_rows = models.PositiveIntegerField(default=20, verbose_name="レイアウト行数")  # マップの行数

    def __str__(self):
        return f"{self.warehouse_number} - {self.name}"


# 倉庫ロケーション（レイアウト上の棚配置）マスター

    class Meta:
        verbose_name = "倉庫"
        verbose_name_plural = "倉庫"


class WarehouseLocation(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7 を使用
    warehouse = models.ForeignKey(
        Warehouse,
        on_delete=models.CASCADE,
        related_name="locations",
        verbose_name="倉庫",
    )
    code = models.CharField(max_length=100, verbose_name="棚番")  # Inventory.location の文字列と一致させる
    name = models.CharField(max_length=255, blank=True, verbose_name="ロケーション名")
    pos_x = models.PositiveIntegerField(verbose_name="X座標(列)")
    pos_y = models.PositiveIntegerField(verbose_name="Y座標(行)")
    width = models.PositiveIntegerField(default=1, verbose_name="幅(マス数)")
    height = models.PositiveIntegerField(default=1, verbose_name="高さ(マス数)")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "棚番"
        verbose_name_plural = "棚番"
        constraints = [
            models.UniqueConstraint(fields=["warehouse", "code"], name="unique_warehouse_location_code"),
        ]

    def __str__(self):
        return f"{self.warehouse.warehouse_number} - {self.code}"


# 在庫用途マスター(同じ品番の在庫を「何用の部品か」で区別して持つための区分)
class StockPurpose(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7 を使用
    code = models.CharField(max_length=50, unique=True, verbose_name="用途コード")
    name = models.CharField(max_length=255, verbose_name="用途名")
    is_active = models.BooleanField(default=True, verbose_name="有効フラグ")

    def __str__(self):
        return f"{self.code} - {self.name}"


# 顧客マスター

    class Meta:
        verbose_name = "用途"
        verbose_name_plural = "用途"


class Customer(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7 を使用
    code = models.CharField(max_length=50, unique=True, verbose_name="顧客コード")
    name = models.CharField(max_length=255, verbose_name="顧客名")
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.code} - {self.name}"


# ワークセンターマスター

    class Meta:
        verbose_name = "顧客"
        verbose_name_plural = "顧客"


class WorkCenter(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7 を使用
    code = models.CharField(max_length=50, unique=True, verbose_name="ワークセンターコード")
    name = models.CharField(max_length=255, verbose_name="ワークセンター名")
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.code} - {self.name}"


# 標準単価マスター

    class Meta:
        verbose_name = "ワークセンター"
        verbose_name_plural = "ワークセンター"


class UnitCost(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7 を使用
    item = models.ForeignKey(
        Item,
        to_field="code",
        db_column="item",
        on_delete=models.PROTECT,
        verbose_name="品目",
        related_name="unit_costs",
    )
    cost = models.DecimalField(max_digits=12, decimal_places=2, verbose_name="標準単価")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "標準単価"
        verbose_name_plural = "標準単価"
        constraints = [
            models.UniqueConstraint(fields=["item"], name="unique_unitcost_item"),
        ]

    def __str__(self):
        return f"{self.item_id} - {self.cost}"


# 使用部品構成マスター（BOM: 製品ごとの使用部品構成）
class BillOfMaterial(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7 を使用
    product = models.ForeignKey(
        Item,
        to_field="code",
        db_column="product",
        on_delete=models.PROTECT,
        verbose_name="親品目（製品・中間品）",
        related_name="bom_as_product",
    )
    material = models.ForeignKey(
        Item,
        to_field="code",
        db_column="material",
        on_delete=models.PROTECT,
        verbose_name="使用部品",
        related_name="bom_as_material",
    )
    quantity = models.DecimalField(max_digits=12, decimal_places=3, verbose_name="所要数量（親品目1個あたり）")
    remarks = models.TextField(blank=True, null=True, verbose_name="備考")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "使用部品構成"
        verbose_name_plural = "使用部品構成"
        constraints = [
            models.UniqueConstraint(fields=["product", "material"], name="unique_bom_product_material"),
        ]
        ordering = ["product__code", "material__code"]

    def __str__(self):
        return f"{self.product_id} - {self.material_id} ({self.quantity})"


# 稼働日カレンダー: 曜日ごとの基本稼働パターン(1レコードのみ使用)
class WorkCalendarSetting(models.Model):
    monday = models.BooleanField(default=True, verbose_name="月曜")
    tuesday = models.BooleanField(default=True, verbose_name="火曜")
    wednesday = models.BooleanField(default=True, verbose_name="水曜")
    thursday = models.BooleanField(default=True, verbose_name="木曜")
    friday = models.BooleanField(default=True, verbose_name="金曜")
    saturday = models.BooleanField(default=False, verbose_name="土曜")
    sunday = models.BooleanField(default=False, verbose_name="日曜")

    WEEKDAY_FIELDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]  # date.weekday() 順

    class Meta:
        verbose_name = "稼働日カレンダー設定"

    @classmethod
    def load(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj

    def weekday_flags(self):
        return [getattr(self, f) for f in self.WEEKDAY_FIELDS]


# 稼働日カレンダー: 日付ごとの例外(祝日・休業日を休みに、休日出勤を稼働日に上書き)
class WorkCalendarDay(models.Model):
    date = models.DateField(unique=True, verbose_name="日付")
    is_workday = models.BooleanField(default=False, verbose_name="稼働日")  # False=休業日 / True=特別稼働日
    note = models.CharField(max_length=255, blank=True, default="", verbose_name="備考")

    class Meta:
        verbose_name = "稼働日カレンダー例外日"
        ordering = ["date"]

    def __str__(self):
        return f"{self.date} {'稼働' if self.is_workday else '休業'}"
