from django.conf import settings
from rest_framework import serializers

from base import feature_settings
from base.feature_settings import apply_terms, lazy_terms
from master.models import Item, StockPurpose, Warehouse, WorkCenter

from .models import MaterialAllocation, PartsUsed, ProductionPlan, ProductionPlanMaterial, WorkProgress
from .services.materials import allocated_quantity_by_material, calc_required_quantity, normal_allocations
from .services.progress import default_finished_goods_destination


class ProductionPlanSerializer(serializers.ModelSerializer):
    status_display = serializers.CharField(source="get_status_display", read_only=True)  # 表示名用
    product_code = serializers.SlugRelatedField(
        source="product",
        slug_field="code",
        queryset=Item.objects.filter(item_type__in=Item.PRODUCIBLE_TYPES)
    )
    parent_plan_name = serializers.CharField(source="parent_plan.plan_name", read_only=True, default=None)
    merged_into_name = serializers.CharField(source="merged_into.plan_name", read_only=True, default=None)
    # 統合計画のとき、統合元の計画の数(ProductionPlanViewSet で集計)
    merged_plan_count = serializers.IntegerField(read_only=True, default=0)
    # 使う在庫の用途コード。この用途の在庫を先に、足りなければ汎用の在庫を使う(空は汎用のみ)。
    purpose = serializers.SlugRelatedField(
        source="purpose_rel",
        slug_field="code",
        queryset=StockPurpose.objects.filter(is_active=True),
        allow_null=True,
        required=False,
    )
    # 材料の出庫先ライン(ワークセンターコード)。引当時の既定値になる(空は未指定)。
    line = serializers.SlugRelatedField(
        source="line_rel", slug_field="code", queryset=WorkCenter.objects.all(), allow_null=True, required=False
    )
    # 在庫で足りるが、子計画を立てるか在庫を使うかが未決定の中間品の数(ProductionPlanViewSet で集計)
    pending_intermediate_count = serializers.IntegerField(read_only=True, default=0)
    child_plan_count = serializers.IntegerField(read_only=True, default=0)
    # 製品のBOMマスター(構成マスター)が登録されているか(ProductionPlanViewSet で注釈)
    has_bom = serializers.BooleanField(read_only=True, default=True)
    # 完成品の入庫倉庫・棚番。完了済みの計画は計上した倉庫・棚番、未完了の計画は完了報告での初期値
    # (品番マスタのデフォルト入庫倉庫・棚番、倉庫が無ければ既定の完成品倉庫)。
    finished_goods_warehouse = serializers.SerializerMethodField()
    finished_goods_location = serializers.SerializerMethodField()

    def _finished_goods_destination(self, obj):
        if obj.status == ProductionPlan.Status.COMPLETED:
            if obj.finished_goods_warehouse:
                return obj.finished_goods_warehouse, obj.finished_goods_location or ""
            return settings.DEFAULT_FINISHED_GOODS_WAREHOUSE, ""
        return default_finished_goods_destination(obj)

    def get_finished_goods_warehouse(self, obj):
        return self._finished_goods_destination(obj)[0]

    def get_finished_goods_location(self, obj):
        return self._finished_goods_destination(obj)[1]

    class Meta:
        model = ProductionPlan
        fields = [
            "id",
            "plan_name",
            "product_code",
            "production_plan",  # FK to another ProductionPlan (referenced plan)
            "planned_quantity",
            "planned_start_datetime",
            "planned_end_datetime",
            "actual_start_datetime",
            "actual_end_datetime",
            "status",  # ステータスの内部キー (例: 'PENDING', 'IN_PROGRESS')
            "status_display",  # ステータスの表示名 (例: '未着手', '進行中')
            "parent_plan",
            "parent_plan_name",
            "merged_into",
            "merged_into_name",
            "merged_plan_count",
            "purpose",
            "line",
            "child_plan_count",
            "pending_intermediate_count",
            "expand_intermediates",  # 中間品の子計画を作らず、材料まで展開して所要部品にする
            "has_bom",
            "finished_goods_warehouse",  # 完成品の入庫倉庫 (読み取り専用)
            "finished_goods_location",  # 完成品の入庫棚番 (読み取り専用)
            "remarks",
            "created_at",
            "updated_at",
        ]
        # status/実績日時は完成品の在庫計上・材料消費を伴う update_production_progress_service
        # (ProductionPlanViewSet.update_progress) 経由でのみ変更させ、直接のPATCHでは変更不可にする。
        read_only_fields = [
            "id",
            "created_at",
            "updated_at",
            "status",
            "status_display",
            "actual_start_datetime",
            "actual_end_datetime",
            "parent_plan",
            "merged_into",
        ]

    def validate(self, data):
        """
        Check that planned_start_datetime is before planned_end_datetime.
        Handles both create (POST) and partial update (PATCH) scenarios.
        """
        # On updates (PATCH), self.instance will be populated.
        # On creates (POST), self.instance will be None.

        # Determine the start and end datetimes to validate.
        # Use the incoming data if present, otherwise fall back to the existing instance's value (for PATCH).
        if self.instance:  # This is an update
            planned_start = data.get("planned_start_datetime", self.instance.planned_start_datetime)
            planned_end = data.get("planned_end_datetime", self.instance.planned_end_datetime)
        else:  # This is a create
            # For create, model fields planned_start_datetime and planned_end_datetime are required.
            # DRF would have raised a "this field is required" error already if not present.
            planned_start = data.get("planned_start_datetime")
            planned_end = data.get("planned_end_datetime")

        # Only proceed with validation if both dates are available.
        # This check is mostly for safety; for create, they are required by the model,
        # and for update, we've fetched them from data or instance.
        # 製品を変えると所要部品をBOMマスターからコピーし直すため、引当が残っている計画では変更させない
        new_product = data.get("product")
        if self.instance and new_product is not None and new_product.code != self.instance.product_id:
            if normal_allocations(self.instance.material_allocations.all()).exists():
                raise serializers.ValidationError(
                    {"product_code": apply_terms("部品の引当がある生産計画の製品は変更できません。先に引当を解除してください。")}
                )

        if self.instance:
            self._validate_merge_restrictions(data)
            # 完了・中止・統合済みの計画の数量や製品を後から変えると、実績や統合元との整合が崩れる
            terminal = (
                ProductionPlan.Status.COMPLETED,
                ProductionPlan.Status.CANCELLED,
                ProductionPlan.Status.MERGED,
            )
            if self.instance.status in terminal:
                quantity_changed = (
                    "planned_quantity" in data and data["planned_quantity"] != self.instance.planned_quantity
                )
                product_changed = new_product is not None and new_product.code != self.instance.product_id
                if quantity_changed or product_changed:
                    raise serializers.ValidationError("完了・中止・統合済みの生産計画の数量・製品は変更できません。")
            # 引当済みの数量を下回るように計画数量を減らすと、所要量を超えて引き当てた状態になる
            new_quantity = data.get("planned_quantity")
            if new_quantity is not None and new_quantity < self.instance.planned_quantity:
                if normal_allocations(self.instance.material_allocations.all()).exists():
                    raise serializers.ValidationError(
                        {"planned_quantity": apply_terms("部品の引当がある生産計画の数量は減らせません。先に引当を解除してください。")}
                    )

        if (
            self.instance
            and "expand_intermediates" in data
            and data["expand_intermediates"] != self.instance.expand_intermediates
            and feature_settings.get_child_plan_mode() != "per_plan"
        ):
            raise serializers.ValidationError(
                {"expand_intermediates": "中間品の子計画を作るかは、システム設定で計画ごとに選ぶ設定のときだけ変更できます。"}
            )
        # 中間品を展開するかを変えると所要部品を作り直すため、引当や子計画が残っている計画では変更させない
        if (
            self.instance
            and "expand_intermediates" in data
            and data["expand_intermediates"] != self.instance.expand_intermediates
        ):
            if normal_allocations(self.instance.material_allocations.all()).exists():
                raise serializers.ValidationError(
                    {
                        "expand_intermediates": apply_terms(
                            "部品の引当がある生産計画は中間品の展開を変更できません。先に引当を解除してください。"
                        )
                    }
                )
            if self.instance.child_plans.filter(status__in=("PENDING", "IN_PROGRESS", "ON_HOLD")).exists():
                raise serializers.ValidationError(
                    {"expand_intermediates": "中間品の子計画がある生産計画は中間品の展開を変更できません。"}
                )

        # 用途を変えると使う在庫が変わるため、引当が残っている計画では変更させない
        if self.instance and "purpose_rel" in data and data["purpose_rel"] != self.instance.purpose_rel:
            if normal_allocations(self.instance.material_allocations.all()).exists():
                raise serializers.ValidationError(
                    {"purpose": apply_terms("部品の引当がある生産計画の用途は変更できません。先に引当を解除してください。")}
                )

        if planned_start is not None and planned_end is not None:
            if planned_start >= planned_end:
                # The error message points to 'planned_end_datetime'.
                # A more general message could be:
                # "Planned start datetime must be before planned end datetime."
                raise serializers.ValidationError(
                    {"planned_end_datetime": "Planned end datetime must be after planned start datetime."}
                )
        return data

    # 統合元の計画で変更できる項目(それ以外は統合計画で扱う)
    MERGED_SOURCE_EDITABLE_FIELDS = ("remarks",)
    # 統合計画で変更できない項目(元計画の品番・用途・数量を合算した計画のため)
    MERGED_TARGET_LOCKED_FIELDS = ("product", "purpose_rel", "planned_quantity", "expand_intermediates")

    def _validate_merge_restrictions(self, data):
        instance = self.instance
        changed = [key for key, value in data.items() if getattr(instance, key, value) != value]
        if instance.status == ProductionPlan.Status.MERGED or instance.merged_into_id:
            if any(key not in self.MERGED_SOURCE_EDITABLE_FIELDS for key in changed):
                raise serializers.ValidationError(
                    "統合済みの生産計画は備考以外を変更できません。統合先の生産計画で変更するか、統合を解除してください。"
                )
        elif instance.merged_plans.exists():
            if any(key in self.MERGED_TARGET_LOCKED_FIELDS for key in changed):
                raise serializers.ValidationError(
                    "統合計画の製品・用途・数量は変更できません。変更する場合は統合を解除してください。"
                )


class PartsUsedSerializer(serializers.ModelSerializer):
    """
    使用部品モデルのためのシリアライザ
    """
    part_code = serializers.SlugRelatedField(
        source="part",
        slug_field="code",
        queryset=Item.objects.filter(item_type="material")
    )
    warehouse = serializers.SlugRelatedField(
        source="warehouse_rel",
        slug_field="warehouse_number",
        queryset=Warehouse.objects.all(),
        allow_null=True,
        required=False
    )

    class Meta:
        model = PartsUsed
        fields = [
            "id",
            "production_plan",  # 生産計画へのForeignKey
            "part_code",
            "warehouse",  # 追加
            "quantity_used",
            "used_datetime",
            "remarks",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]


class RequiredPartWarehouseSerializer(serializers.Serializer):
    warehouse = serializers.CharField()
    available_quantity = serializers.IntegerField(help_text="この倉庫の引当可能数")


class RequiredPartSerializer(serializers.Serializer):
    """生産計画の所要部品と引当状況(plans/{id}/required-parts/ の応答)。"""

    part_code = serializers.CharField()
    part_name = serializers.CharField()
    unit = serializers.CharField()
    quantity_per_unit = serializers.DecimalField(max_digits=12, decimal_places=3, help_text="製品1個あたり所要数量")
    required_quantity = serializers.IntegerField(help_text="計画全体の所要数量")
    already_allocated_quantity = serializers.IntegerField(help_text="所要量に対して引当済の数量")
    additional_issued_quantity = serializers.IntegerField(help_text="所要量とは別に追加出庫した数量")
    inventory_quantity = serializers.IntegerField(help_text="全倉庫の引当可能数の合計")
    warehouses = RequiredPartWarehouseSerializer(many=True, help_text="引当可能な在庫がある倉庫(引当時に選ぶ)")


class ProductionPlanMaterialSerializer(serializers.ModelSerializer):
    """生産計画ごとの所要部品。所要数量(計画全体)は1個あたり所要数量と計画数量から計算する。"""

    production_plan = serializers.PrimaryKeyRelatedField(queryset=ProductionPlan.objects.all())
    material_code = serializers.SlugRelatedField(
        source="material",
        slug_field="code",
        queryset=Item.objects.filter(item_type__in=Item.CONSUMABLE_TYPES),
        error_messages={"does_not_exist": lazy_terms("指定された部品コードは存在しないか、部品・中間品として登録されていません。")},
    )
    material_name = serializers.CharField(source="material.name", read_only=True)
    material_unit = serializers.CharField(source="material.unit", read_only=True)
    material_item_type = serializers.CharField(source="material.item_type", read_only=True)
    supply_method_display = serializers.CharField(source="get_supply_method_display", read_only=True)

    class Meta:
        model = ProductionPlanMaterial
        fields = [
            "id",
            "production_plan",
            "material_code",
            "material_name",
            "material_unit",
            "material_item_type",
            "quantity_per_unit",
            "required_quantity",
            "supply_method",
            "supply_method_display",
            "remarks",
            "created_at",
            "updated_at",
        ]
        # 手配方法は arrange-intermediates で決める
        read_only_fields = ["id", "required_quantity", "supply_method", "created_at", "updated_at"]
        validators = []  # (計画, 部品) の重複は validate() で日本語のメッセージにして返す

    def validate_quantity_per_unit(self, value):
        if value <= 0:
            raise serializers.ValidationError("所要数量は0より大きい値を入力してください。")
        return value

    def validate(self, attrs):
        instance = self.instance
        plan = attrs.get("production_plan", getattr(instance, "production_plan", None))
        material = attrs.get("material", getattr(instance, "material", None))
        quantity_per_unit = attrs.get("quantity_per_unit", getattr(instance, "quantity_per_unit", None))

        if instance and plan.pk != instance.production_plan_id:
            raise serializers.ValidationError({"production_plan": "所要部品の生産計画は変更できません。"})
        ensure_plan_materials_editable(plan)
        if material.code == plan.product_id:
            raise serializers.ValidationError({"material_code": "計画の製品自身は部品にできません。"})
        duplicates = ProductionPlanMaterial.objects.filter(production_plan=plan, material=material)
        if instance:
            duplicates = duplicates.exclude(pk=instance.pk)
        if duplicates.exists():
            raise serializers.ValidationError({"material_code": "この部品は既にこの生産計画に登録されています。"})

        allocated = allocated_quantity_by_material(plan)
        if instance and material.code != instance.material_id and allocated.get(instance.material_id, 0) > 0:
            raise serializers.ValidationError(
                {"material_code": "引当済みの部品は別の部品に変更できません。先に引当を解除してください。"}
            )
        required = calc_required_quantity(quantity_per_unit, plan.planned_quantity)
        if required < allocated.get(material.code, 0):
            raise serializers.ValidationError(
                {
                    "quantity_per_unit": (
                        f"所要数量({required})が引当済数量({allocated[material.code]})を下回ります。"
                        "先に引当を解除してください。"
                    )
                }
            )
        attrs["required_quantity"] = required
        if instance and material.code != instance.material_id:
            attrs["supply_method"] = ProductionPlanMaterial.SupplyMethod.UNDECIDED
        return attrs


def ensure_plan_materials_editable(plan):
    """完了・中止した計画の所要部品は履歴として固定する。統合元の所要部品は統合計画に合算済みのため変更させない。"""
    if plan.status in (ProductionPlan.Status.COMPLETED, ProductionPlan.Status.CANCELLED, ProductionPlan.Status.MERGED):
        raise serializers.ValidationError(f"{plan.get_status_display()}の生産計画の部品構成は変更できません。")
    if plan.merged_into_id:
        raise serializers.ValidationError("統合済みの生産計画の部品構成は変更できません。")


class MaterialAllocationSerializer(serializers.ModelSerializer):
    """
    材料引当モデルのためのシリアライザ
    """

    status_display = serializers.CharField(source="get_status_display", read_only=True)
    allocation_type_display = serializers.CharField(source="get_allocation_type_display", read_only=True)
    production_plan_name = serializers.CharField(source="production_plan.plan_name", read_only=True)
    product_code = serializers.CharField(source="production_plan.product_id", read_only=True, default="")
    product_name = serializers.CharField(source="production_plan.product.name", read_only=True, default="")
    material_code = serializers.SlugRelatedField(source="material", slug_field="code", read_only=True)
    material_name = serializers.CharField(source="material.name", read_only=True, default="")
    warehouse = serializers.SlugRelatedField(source="warehouse_rel", slug_field="warehouse_number", read_only=True)
    purpose = serializers.SlugRelatedField(source="purpose_rel", slug_field="code", read_only=True)
    # 出庫先ライン。未出庫(引当済)の間だけ変更できる(validateで制限)。
    line = serializers.SlugRelatedField(
        source="line_rel", slug_field="code", queryset=WorkCenter.objects.all(), allow_null=True, required=False
    )
    merged_from = serializers.SerializerMethodField()

    def get_merged_from(self, obj):
        """統合計画への引当のとき、統合元の計画と、この部品の所要数量(納期順)。引当を元の計画ごとに表示するために使う。"""
        originals = sorted(
            obj.production_plan.merged_plans.all(),
            key=lambda p: (p.planned_end_datetime, p.planned_start_datetime, p.created_at),
        )
        result = []
        for plan in originals:
            required = sum(
                (m.required_quantity for m in plan.materials.all() if m.material_id == obj.material_id), 0
            )
            result.append(
                {
                    "id": str(plan.pk),
                    "plan_name": plan.plan_name,
                    "planned_quantity": plan.planned_quantity,
                    "planned_end_datetime": plan.planned_end_datetime,
                    "required_quantity": required,
                }
            )
        return result

    class Meta:
        model = MaterialAllocation
        fields = [
            "id",
            "production_plan",
            "production_plan_name",
            "product_code",
            "product_name",
            "material_code",
            "material_name",
            "warehouse",
            "purpose",
            "line",
            "allocated_quantity",
            "allocation_datetime",
            "status",
            "status_display",
            "allocation_type",
            "allocation_type_display",
            "merged_from",
            "remarks",
            "created_at",
            "updated_at",
        ]
        # 引当内容は在庫の reserved と連動するため、作成は plans/{id}/allocate-materials/、
        # status の変更は change-status アクション、解除は削除(destroy)経由でのみ行う。
        # 直接の更新で変更できるのは備考のみ。
        read_only_fields = [
            "id",
            "created_at",
            "updated_at",
            "production_plan",
            "allocated_quantity",
            "allocation_datetime",
            "status",
            "status_display",
            "allocation_type",
            "allocation_type_display",
            "production_plan_name",
            "product_code",
            "product_name",
            "material_name",
        ]

    def validate(self, data):
        # 出庫済み・返却済みの引当は履歴のためラインを変更できない
        if self.instance and "line_rel" in data and data["line_rel"] != self.instance.line_rel:
            if self.instance.status != MaterialAllocation.Status.ALLOCATED:
                raise serializers.ValidationError({"line": apply_terms("出庫済み・返却済みの引当はラインを変更できません。")})
        return data

    def update(self, instance, validated_data):
        instance = super().update(instance, validated_data)
        # 引当に連動する内部受注(出庫予定)のラインも揃える
        if "line_rel" in validated_data:
            from inventory.models import SalesOrder

            from .services.allocation import build_internal_so_order_number

            SalesOrder.objects.filter(order_number=build_internal_so_order_number(instance.id)).update(
                line_rel=instance.line_rel
            )
        return instance


class WorkProgressSerializer(serializers.ModelSerializer):
    """
    作業進捗モデルのためのシリアライザ
    """

    status_display = serializers.CharField(source="get_status_display", read_only=True)
    production_plan_name = serializers.CharField(source="production_plan.plan_name", read_only=True)
    operator_username = serializers.CharField(source="operator.username", read_only=True, allow_null=True)

    class Meta:
        model = WorkProgress
        fields = [
            "id",
            "production_plan",
            "production_plan_name",
            "process_step",
            "operator",
            "operator_username",
            "start_datetime",
            "end_datetime",
            "quantity_completed",
            "actual_reported_quantity",
            "defective_reported_quantity",
            "status",
            "status_display",
            "remarks",
            "created_at",
            "updated_at",
        ]
        # status/quantity系は在庫調整・材料消費を伴う update_production_progress_service
        # (ProductionPlanViewSet.update_progress) 経由でのみ変更させ、直接のPATCHでは変更不可にする。
        read_only_fields = [
            "id",
            "created_at",
            "updated_at",
            "status",
            "quantity_completed",
            "actual_reported_quantity",
            "defective_reported_quantity",
            "status_display",
            "production_plan_name",
            "operator_username",
        ]

    def validate(self, data):
        """
        Check that start_datetime is before end_datetime.
        Handles both create (POST) and partial update (PATCH) scenarios.
        """
        # 全体進捗の行は完成品在庫・材料消費の計上と連動しており、完了の取消・数量変更で前回の完了数量を読むため、
        # 進捗更新(update-progress)だけが作成・管理する。直接の作成・工程名の変更・別計画への付け替えはさせない。
        overall = WorkProgress.OVERALL_PROCESS_STEP
        if data.get("process_step") == overall and (not self.instance or self.instance.process_step != overall):
            raise serializers.ValidationError(
                {"process_step": f"工程名「{overall}」は全体進捗用のため使えません。進捗更新から登録してください。"}
            )
        if self.instance and self.instance.process_step == overall:
            for field in ("process_step", "production_plan"):
                if field in data and data[field] != getattr(self.instance, field):
                    raise serializers.ValidationError("全体進捗の工程名・生産計画は変更できません。")

        if self.instance:  # This is an update
            start = data.get("start_datetime", self.instance.start_datetime)
            end = data.get("end_datetime", self.instance.end_datetime)
        else:  # This is a create
            start = data.get("start_datetime")
            end = data.get("end_datetime")

        # 進捗更新で開始と同時に完了した行は開始=終了になるため、同時刻は許可する
        if start and end:
            if start > end:
                raise serializers.ValidationError({"end_datetime": "End datetime must be after start datetime."})
        return data


class IntermediateChildPlanSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    plan_name = serializers.CharField()
    planned_quantity = serializers.IntegerField()
    planned_start_datetime = serializers.DateTimeField()
    planned_end_datetime = serializers.DateTimeField()
    status = serializers.CharField()
    status_display = serializers.CharField()


class IntermediateRequirementSerializer(serializers.Serializer):
    """生産計画の中間品ごとの手配状況 (services.intermediates.get_intermediate_requirements)。"""

    material_code = serializers.CharField()
    material_name = serializers.CharField()
    unit = serializers.CharField(allow_null=True)
    required_quantity = serializers.IntegerField()
    allocated_quantity = serializers.IntegerField()
    child_planned_quantity = serializers.IntegerField()
    projected_available_quantity = serializers.IntegerField()
    uncovered_quantity = serializers.IntegerField()
    shortage_quantity = serializers.IntegerField()
    supply_method = serializers.CharField(allow_blank=True)
    supply_method_display = serializers.CharField()
    status = serializers.CharField()
    child_plans = IntermediateChildPlanSerializer(many=True)
