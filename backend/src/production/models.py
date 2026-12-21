from django.conf import settings
from django.db import models
from django.utils import timezone
from uuid6 import uuid7

from base.model_utils import fk_id_alias

# Create your models here.


class ProductionPlan(models.Model):
    """
    生産計画モデル
    """

    class Status(models.TextChoices):
        PENDING = "PENDING", "未着手"
        IN_PROGRESS = "IN_PROGRESS", "進行中"
        COMPLETED = "COMPLETED", "完了"
        ON_HOLD = "ON_HOLD", "保留"
        CANCELLED = "CANCELLED", "中止"
        # 同一品番の計画をまとめた統合計画に引き継がれた計画。以降の引当・生産は統合計画で行う。
        MERGED = "MERGED", "統合済"

    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7を使用
    STATUS_CHOICES = Status.choices

    plan_name = models.CharField(max_length=255, verbose_name="計画名")
    product = models.ForeignKey(
        "master.Item",
        to_field="code",
        db_column="product_code",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="製品",
        limit_choices_to={"item_type__in": ("product", "intermediate")}
    )

    product_code = fk_id_alias("product")
    # 使う在庫の用途。ここで指定した用途の在庫を先に使い、足りなければ汎用の在庫を使う(他の用途の在庫は使わない)。空は汎用のみ。
    purpose_rel = models.ForeignKey(
        "master.StockPurpose",
        to_field="code",
        db_column="purpose",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="用途",
    )
    purpose = fk_id_alias("purpose_rel")
    # 出庫先のライン(ワークセンター)。空は未指定。
    line_rel = models.ForeignKey(
        "master.WorkCenter",
        to_field="code",
        db_column="line",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="ライン",
    )
    line = fk_id_alias("line_rel")

    # 中間品の子計画の場合、その中間品を使う親の生産計画。親を削除しても子計画(着手済みの場合がある)は残す。
    parent_plan = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="child_plans",
        verbose_name="親生産計画",
    )

    # 統合済みの計画が、まとめ先の統合計画を指す。
    merged_into = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="merged_plans",
        verbose_name="統合先生産計画",
    )

    # True の計画は、所要部品を中間品のBOMの下の材料まで展開して持ち、中間品の子計画は作らない。
    # 材料の引当・ピッキングと作業進捗は、この計画だけで行う。
    expand_intermediates = models.BooleanField(
        default=False,
        verbose_name="中間品を展開",
        help_text="中間品の子計画を作らず、中間品を材料まで展開して所要部品にします。",
    )

    production_plan = models.CharField(
        max_length=255,  # 参照する計画名などを想定
        null=True,
        blank=True,
        verbose_name="参照生産計画",
        help_text="参照する生産計画の名前や識別子を文字列で記録します。",
    )
    # 完成品を計上した倉庫・棚番。完了報告で指定した値(初期値は品番マスタのデフォルト入庫倉庫・棚番、
    # 倉庫が無ければ既定の完成品倉庫)を記録し、完了数量の増減・完了の取消はこの倉庫に対して行う。
    # 完了前、および記録を始める前に完了した計画は空(空の場合は既定の完成品倉庫を使う)。
    finished_goods_warehouse_rel = models.ForeignKey(
        "master.Warehouse",
        to_field="warehouse_number",
        db_column="finished_goods_warehouse",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="finished_goods_plans",
        verbose_name="完成品の入庫倉庫",
    )
    finished_goods_warehouse = fk_id_alias("finished_goods_warehouse_rel")
    finished_goods_location = models.CharField(
        max_length=255, null=True, blank=True, verbose_name="完成品の入庫棚番"
    )
    planned_quantity = models.PositiveIntegerField(verbose_name="計画数量")
    planned_start_datetime = models.DateTimeField(verbose_name="計画開始日時")
    planned_end_datetime = models.DateTimeField(verbose_name="計画終了日時")
    actual_start_datetime = models.DateTimeField(null=True, blank=True, verbose_name="実績開始日時")
    actual_end_datetime = models.DateTimeField(null=True, blank=True, verbose_name="実績終了日時")
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default="PENDING", verbose_name="ステータス")
    remarks = models.TextField(blank=True, null=True, verbose_name="備考")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="作成日時")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="更新日時")

    def __str__(self):
        return f"{self.plan_name} ({self.product_code})"

    class Meta:
        verbose_name = "生産計画"
        verbose_name_plural = "生産計画"
        ordering = ["-planned_start_datetime"]


class PartsUsed(models.Model):
    """
    使用部品モデル(旧: 参照生産計画の文字列キー単位の部品構成)

    生産計画の所要部品は ProductionPlanMaterial に移行したため、業務処理からは参照しない。
    既存データの確認用に残している。
    """

    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7を使用
    # production_plan = models.ForeignKey(
    #     ProductionPlan, on_delete=models.CASCADE, related_name='parts_used', verbose_name="生産計画"
    # )
    # TODO: master.Partモデルが定義されたらForeignKeyに変更する
    # part = models.ForeignKey('master.Part', on_delete=models.PROTECT, verbose_name="部品")
    production_plan = models.CharField(
        max_length=255,  # 生産計画の名前やIDを文字列として保存
        verbose_name="生産計画識別子",
        help_text="関連する生産計画の名前やIDなどの識別子を文字列で記録します。",
    )
    part = models.ForeignKey(
        "master.Item",
        to_field="code",
        db_column="part_code",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="部品",
        limit_choices_to={"item_type": "material"}
    )
    warehouse_rel = models.ForeignKey(
        "master.Warehouse",
        to_field="warehouse_number",
        db_column="warehouse",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="使用倉庫"
    )

    part_code = fk_id_alias("part")

    warehouse = fk_id_alias("warehouse_rel")

    quantity_used = models.PositiveIntegerField(verbose_name="使用数量")
    used_datetime = models.DateTimeField(default=timezone.now, verbose_name="使用日時")
    remarks = models.TextField(blank=True, null=True, verbose_name="備考")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="作成日時")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="更新日時")

    def __str__(self):
        # production_plan は文字列フィールドになったため、直接参照します。
        # 以前のように .plan_name でアクセスすることはできません。
        # 表示する文字列が生産計画のIDや名前を直接含むことを想定しています。
        warehouse_display = f" from Warehouse: {self.warehouse}" if self.warehouse else ""
        return f"{self.part_code} - {self.quantity_used} units for P.Plan: {self.production_plan}{warehouse_display}"

    class Meta:
        verbose_name = "使用部品"
        verbose_name_plural = "使用部品"
        ordering = ["-used_datetime"]


class MaterialAllocation(models.Model):
    """
    材料引当モデル
    """

    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7を使用

    class Status(models.TextChoices):
        ALLOCATED = "ALLOCATED", "引当済"
        ISSUED = "ISSUED", "ピッキング済"
        RETURNED = "RETURNED", "返却済"

    class AllocationType(models.TextChoices):
        # 通常: 所要部品に対する引当。生産完了時に消費する。
        NORMAL = "NORMAL", "通常"
        # 追加ピッキング: 歩留まり・ロス等で所要量を超えて必要になった分。引当を経ずに即時ピッキングし、所要量の消化には数えない。
        ADDITIONAL = "ADDITIONAL", "追加ピッキング"

    STATUS_CHOICES = Status.choices

    production_plan = models.ForeignKey(
        ProductionPlan, on_delete=models.CASCADE, related_name="material_allocations", verbose_name="生産計画"
    )
    material = models.ForeignKey(
        "master.Item",
        to_field="code",
        db_column="material_code",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="材料",
        limit_choices_to={"item_type__in": ("material", "intermediate")}
    )
    warehouse_rel = models.ForeignKey(
        "master.Warehouse",
        to_field="warehouse_number",
        db_column="warehouse",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="引当倉庫"
    )

    material_code = fk_id_alias("material")

    warehouse = fk_id_alias("warehouse_rel")
    # 引当時点の生産計画の用途(引当・出庫・返却は同じ用途の在庫を動かす)。
    purpose_rel = models.ForeignKey(
        "master.StockPurpose",
        to_field="code",
        db_column="purpose",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="用途",
    )
    purpose = fk_id_alias("purpose_rel")
    # 出庫先のライン(ワークセンター)。空は未指定。
    line_rel = models.ForeignKey(
        "master.WorkCenter",
        to_field="code",
        db_column="line",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        verbose_name="ライン",
    )
    line = fk_id_alias("line_rel")
    allocated_quantity = models.PositiveIntegerField(verbose_name="引当数量")
    allocation_datetime = models.DateTimeField(default=timezone.now, verbose_name="引当日時")
    status = models.CharField(
        max_length=20, choices=STATUS_CHOICES, default=Status.ALLOCATED, verbose_name="ステータス"
    )
    allocation_type = models.CharField(
        max_length=20, choices=AllocationType.choices, default=AllocationType.NORMAL, verbose_name="引当区分"
    )
    remarks = models.TextField(blank=True, null=True, verbose_name="備考")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="作成日時")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="更新日時")

    def __str__(self):
        return f"{self.material_code} - {self.allocated_quantity} units for {self.production_plan.plan_name}"

    class Meta:
        verbose_name = "順立て（材料引当）"
        verbose_name_plural = "順立て（材料引当）"
        ordering = ["-allocation_datetime"]


class ProductionPlanMaterial(models.Model):
    """
    生産計画ごとの所要部品(部品構成)。

    計画作成時に BOM マスターの直下の子品目をコピーし、以降は計画ごとに編集できる
    (同じ製品でも計画によって構成が変わるため)。中間品は自身の生産計画で作って在庫から引き当てるため、
    ここには1階層分のみを持つ。倉庫は持たず、引当時に選ぶ。
    """

    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)
    production_plan = models.ForeignKey(
        ProductionPlan, on_delete=models.CASCADE, related_name="materials", verbose_name="生産計画"
    )
    material = models.ForeignKey(
        "master.Item",
        to_field="code",
        db_column="material_code",
        on_delete=models.PROTECT,
        verbose_name="部品",
        limit_choices_to={"item_type__in": ("material", "intermediate")},
    )
    material_code = fk_id_alias("material")
    quantity_per_unit = models.DecimalField(max_digits=12, decimal_places=3, verbose_name="所要数量（製品1個あたり）")
    # 在庫は整数管理のため、1個あたり所要数量 × 計画数量 を切り上げた値。計画数量の変更時に再計算する。
    required_quantity = models.PositiveIntegerField(verbose_name="所要数量（計画全体）")

    class SupplyMethod(models.TextChoices):
        # 中間品をどう手配するか。材料では使わない(常に未決定)。
        UNDECIDED = "", "未決定"
        STOCK = "STOCK", "在庫を使う"
        CHILD_PLAN = "CHILD_PLAN", "子計画を立てる"

    supply_method = models.CharField(
        max_length=20, choices=SupplyMethod.choices, default=SupplyMethod.UNDECIDED, blank=True, verbose_name="手配方法"
    )
    remarks = models.TextField(blank=True, null=True, verbose_name="備考")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="作成日時")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="更新日時")

    class Meta:
        verbose_name = "生産計画所要部品"
        verbose_name_plural = "生産計画所要部品"
        ordering = ["material__code"]
        constraints = [
            models.UniqueConstraint(fields=["production_plan", "material"], name="unique_plan_material"),
        ]

    def __str__(self):
        return f"{self.production_plan.plan_name}: {self.material_code} x {self.required_quantity}"


class WorkProgress(models.Model):
    """
    作業進捗モデル
    """

    # 計画全体の進捗(完了数量の記録)に使う工程名。進捗更新(update-progress)だけが作成・更新する。
    OVERALL_PROCESS_STEP = "Overall Plan Progress"

    class Status(models.TextChoices):
        NOT_STARTED = "NOT_STARTED", "未開始"
        IN_PROGRESS = "IN_PROGRESS", "進行中"
        COMPLETED = "COMPLETED", "完了"
        PAUSED = "PAUSED", "一時停止"

    id = models.UUIDField(primary_key=True, default=uuid7, editable=False)  # UUIDv7を使用
    STATUS_CHOICES = Status.choices

    production_plan = models.ForeignKey(
        ProductionPlan, on_delete=models.CASCADE, related_name="work_progresses", verbose_name="生産計画"
    )
    process_step = models.CharField(max_length=100, verbose_name="工程ステップ")  # 例: '組立', '塗装', '検査'
    operator = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, verbose_name="作業者"
    )
    start_datetime = models.DateTimeField(null=True, blank=True, verbose_name="開始日時")
    end_datetime = models.DateTimeField(null=True, blank=True, verbose_name="終了日時")
    quantity_completed = models.PositiveIntegerField(
        default=0, verbose_name="完了数量 (良品数)"
    )  # This will store the good quantity
    actual_reported_quantity = models.PositiveIntegerField(
        null=True, blank=True, verbose_name="実績報告数量 (総生産数)"
    )
    defective_reported_quantity = models.PositiveIntegerField(null=True, blank=True, verbose_name="不良報告数量")
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default="NOT_STARTED", verbose_name="ステータス")
    remarks = models.TextField(blank=True, null=True, verbose_name="備考")
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="作成日時")
    updated_at = models.DateTimeField(auto_now=True, verbose_name="更新日時")

    def __str__(self):
        return f"{self.production_plan.plan_name} - {self.process_step} ({self.get_status_display()})"

    class Meta:
        verbose_name = "作業進捗"
        verbose_name_plural = "作業進捗"
        ordering = ["production_plan", "start_datetime"]
        constraints = [
            models.UniqueConstraint(
                fields=["production_plan", "process_step"], name="unique_workprogress_plan_process_step"
            )
        ]
