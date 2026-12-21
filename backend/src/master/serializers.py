from django.db import models
from base.feature_settings import lazy_terms
from rest_framework import serializers
from rest_framework.validators import UniqueTogetherValidator, UniqueValidator

from .bom import creates_cycle
from .models import (
    BillOfMaterial,
    Customer,
    Item,
    ItemDefaultLocation,
    StockPurpose,
    Supplier,
    UnitCost,
    Warehouse,
    WarehouseLocation,
    WorkCalendarDay,
    WorkCalendarSetting,
    WorkCenter,
)


class ItemDefaultLocationSerializer(serializers.Serializer):
    """追加のデフォルト入庫場所(倉庫番号+棚番)。倉庫は倉庫マスターに存在するものだけ。空欄の倉庫は倉庫指定なし。"""

    warehouse = serializers.SlugRelatedField(
        source="warehouse_rel",
        slug_field="warehouse_number",
        queryset=Warehouse.objects.all(),
        allow_null=True,
        required=False,
    )
    location = serializers.CharField(max_length=255)

    def validate_location(self, value):
        value = value.strip()
        if not value:
            raise serializers.ValidationError("棚番を入力してください。")
        return value

    def to_representation(self, instance):
        return {"warehouse": instance.warehouse_rel_id or "", "location": instance.location}


class ItemSerializer(serializers.ModelSerializer):
    # Override choice fields to return their display names for list views, as expected by the frontend.
    item_type = serializers.CharField(source="get_item_type_display", read_only=True)
    provision_type = serializers.CharField(source="get_provision_type_display", read_only=True)

    # デフォルト入庫倉庫は倉庫番号で返す
    default_warehouse = serializers.CharField(read_only=True, allow_null=True)
    # 主+追加を合わせたデフォルト入庫場所の一覧と、追加分のみ(読み取り専用)
    default_locations = serializers.ListField(read_only=True)
    extra_default_locations = ItemDefaultLocationSerializer(many=True, read_only=True)

    class Meta:
        model = Item
        fields = (
            "id",
            "name",
            "code",
            "item_type",
            "description",
            "unit",
            "default_warehouse",
            "default_location",
            "default_locations",
            "extra_default_locations",
            "provision_type",
            "lead_time_days",
            "created_at",
        )
        # For create/update, we might not want to expose all fields or handle choices differently.
        # For now, this covers list/detail. Create/update will use forms or a more specific serializer.


class ItemCreateUpdateSerializer(serializers.ModelSerializer):
    # デフォルト入庫倉庫は倉庫番号で受け取る(倉庫マスターに無い倉庫は登録できない。空欄は未設定)
    default_warehouse = serializers.SlugRelatedField(
        source="default_warehouse_rel",
        slug_field="warehouse_number",
        queryset=Warehouse.objects.all(),
        allow_null=True,
        required=False,
    )
    # 主(default_warehouse/default_location)に加えて入庫できる場所。送ると追加分を丸ごと置き換える(省略時は変更しない)
    extra_default_locations = ItemDefaultLocationSerializer(many=True, required=False)
    default_locations = serializers.ListField(read_only=True)

    class Meta:
        model = Item
        fields = [
            "id",
            "name",
            "code",
            "item_type",
            "description",
            "unit",
            "default_warehouse",
            "default_location",
            "extra_default_locations",
            "default_locations",
            "provision_type",
            "lead_time_days",
        ]
        # Add custom error messages for unique fields
        extra_kwargs = {
            "code": {
                "validators": [
                    UniqueValidator(queryset=Item.objects.all(), message="この品番コードは既に使用されています。")
                ],
            },
        }

    def validate(self, attrs):
        attrs = super().validate(attrs)
        extras = attrs.get("extra_default_locations")
        if extras is not None:
            if "default_warehouse_rel" in attrs:
                primary_wh = attrs["default_warehouse_rel"].warehouse_number if attrs["default_warehouse_rel"] else ""
            else:
                primary_wh = (self.instance.default_warehouse or "") if self.instance else ""
            primary_loc = attrs.get("default_location", self.instance.default_location if self.instance else None) or ""
            seen = {(primary_wh, primary_loc)} if primary_loc else set()
            for extra in extras:
                wh = extra["warehouse_rel"].warehouse_number if extra.get("warehouse_rel") else ""
                key = (wh, extra["location"])
                if key in seen:
                    raise serializers.ValidationError(
                        {"extra_default_locations": f"デフォルト入庫場所「{wh or '倉庫指定なし'} / {extra['location']}」が重複しています。"}
                    )
                seen.add(key)
        return attrs

    @staticmethod
    def _save_extras(item, extras):
        item.extra_default_locations.all().delete()
        ItemDefaultLocation.objects.bulk_create(
            ItemDefaultLocation(item=item, warehouse_rel=e.get("warehouse_rel"), location=e["location"], sort_order=i)
            for i, e in enumerate(extras)
        )

    def create(self, validated_data):
        extras = validated_data.pop("extra_default_locations", None)
        item = super().create(validated_data)
        if extras:
            self._save_extras(item, extras)
        return item

    def update(self, instance, validated_data):
        extras = validated_data.pop("extra_default_locations", None)
        item = super().update(instance, validated_data)
        if extras is not None:
            self._save_extras(item, extras)
        return item

    def validate_item_type(self, value):
        # 品目区分を変えると、BOM(親は製品・中間品、使用部品は部品・中間品)の組み合わせが成り立たなくなることがある
        if self.instance is not None and value != self.instance.item_type:
            if BillOfMaterial.objects.filter(
                models.Q(product_id=self.instance.code) | models.Q(material_id=self.instance.code)
            ).exists():
                raise serializers.ValidationError(
                    "使用部品構成(BOM)に登録されている品目の区分は変更できません。先にBOMから外してください。"
                )
            # 生産計画の製品・所要部品・引当で使われている品目は、その使い方ができない区分に変えさせない
            # (製品・中間品だけが生産計画で作れ、部品・中間品だけが部品として使える)
            from production.models import MaterialAllocation, ProductionPlan, ProductionPlanMaterial

            if value not in Item.PRODUCIBLE_TYPES and ProductionPlan.objects.filter(product_id=self.instance.code).exists():
                raise serializers.ValidationError(
                    "生産計画で作る品目に使われているため、製品・中間品以外の区分には変更できません。"
                )
            usable_as_material = ("material", "intermediate")
            if value not in usable_as_material and (
                ProductionPlanMaterial.objects.filter(material_id=self.instance.code).exists()
                or MaterialAllocation.objects.filter(material_id=self.instance.code).exists()
            ):
                raise serializers.ValidationError(
                    "生産計画の部品として使われているため、部品・中間品以外の区分には変更できません。"
                )
        return value

    def get_fields(self):
        # code は inventory/production 等から to_field 経由でFK参照されているため、
        # 作成後に変更すると参照整合性が壊れる。更新時のみ読み取り専用にする。
        fields = super().get_fields()
        if self.instance is not None:
            fields["code"].read_only = True
        return fields


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = ["id", "supplier_number", "name", "contact_person", "phone", "email", "address", "created_at"]


class SupplierCreateUpdateSerializer(serializers.ModelSerializer):
    # Explicitly define email to allow null and add custom validator
    email = serializers.EmailField(allow_blank=True, required=False, allow_null=True)

    class Meta:
        model = Supplier
        fields = ["id", "supplier_number", "name", "contact_person", "phone", "email", "address"]
        extra_kwargs = {
            "supplier_number": {
                "validators": [
                    UniqueValidator(
                        queryset=Supplier.objects.all(), message="このサプライヤー番号は既に使用されています。"
                    )
                ],
            },
        }

    def validate_name(self, value):
        # Custom validation to enforce name uniqueness, which is not a DB constraint.
        qs = Supplier.objects.filter(name=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("このサプライヤー名は他のサプライヤーで既に使用されています。")
        return value

    def validate_email(self, value):
        # Custom validation for email uniqueness (if provided).
        if not value:
            return value
        qs = Supplier.objects.filter(email=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("このメールアドレスは他のサプライヤーで既に使用されています。")
        return value

    def get_fields(self):
        # supplier_number は inventory(PurchaseOrder)等から to_field 経由でFK参照されているため、
        # 作成後に変更すると参照整合性が壊れる。更新時のみ読み取り専用にする。
        fields = super().get_fields()
        if self.instance is not None:
            fields["supplier_number"].read_only = True
        return fields


class WarehouseSerializer(serializers.ModelSerializer):
    class Meta:
        model = Warehouse
        fields = ["id", "warehouse_number", "name", "location", "layout_cols", "layout_rows"]


class WarehouseCreateUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = Warehouse
        fields = ["id", "warehouse_number", "name", "location", "layout_cols", "layout_rows"]
        extra_kwargs = {
            # 倉庫のレイアウト(棚の配置図)は1マス以上(0にすると配置図を描けない)
            "layout_cols": {"min_value": 1},
            "layout_rows": {"min_value": 1},
            "warehouse_number": {
                "validators": [
                    UniqueValidator(queryset=Warehouse.objects.all(), message="この倉庫番号は既に使用されています。")
                ],
            },
        }

    def get_fields(self):
        # warehouse_number は inventory/production 等から to_field 経由でFK参照されているため、
        # 作成後に変更すると参照整合性が壊れる。更新時のみ読み取り専用にする。
        fields = super().get_fields()
        if self.instance is not None:
            fields["warehouse_number"].read_only = True
        return fields


class WarehouseLocationSerializer(serializers.ModelSerializer):
    warehouse = serializers.SlugRelatedField(slug_field="warehouse_number", read_only=True)

    class Meta:
        model = WarehouseLocation
        fields = ["id", "warehouse", "code", "name", "pos_x", "pos_y", "width", "height", "created_at"]


class WarehouseLocationCreateUpdateSerializer(serializers.ModelSerializer):
    warehouse = serializers.SlugRelatedField(slug_field="warehouse_number", queryset=Warehouse.objects.all())

    class Meta:
        model = WarehouseLocation
        fields = ["id", "warehouse", "code", "name", "pos_x", "pos_y", "width", "height"]
        extra_kwargs = {"width": {"min_value": 1}, "height": {"min_value": 1}}
        validators = [
            UniqueTogetherValidator(
                queryset=WarehouseLocation.objects.all(),
                fields=["warehouse", "code"],
                message="この倉庫内で同じ棚番が既に登録されています。",
            )
        ]


class CustomerSerializer(serializers.ModelSerializer):
    class Meta:
        model = Customer
        fields = ["id", "code", "name", "created_at"]


class CustomerCreateUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = Customer
        fields = ["id", "code", "name"]
        extra_kwargs = {
            "code": {
                "validators": [
                    UniqueValidator(queryset=Customer.objects.all(), message="この顧客コードは既に使用されています。")
                ],
            },
        }

    def get_fields(self):
        fields = super().get_fields()
        if self.instance is not None:
            fields["code"].read_only = True
        return fields


class WorkCenterSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkCenter
        fields = ["id", "code", "name", "created_at"]


class WorkCenterCreateUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkCenter
        fields = ["id", "code", "name"]
        extra_kwargs = {
            "code": {
                "validators": [
                    UniqueValidator(
                        queryset=WorkCenter.objects.all(), message="このワークセンターコードは既に使用されています。"
                    )
                ],
            },
        }

    def get_fields(self):
        fields = super().get_fields()
        if self.instance is not None:
            fields["code"].read_only = True
        return fields


class UnitCostSerializer(serializers.ModelSerializer):
    item = serializers.SlugRelatedField(slug_field="code", queryset=Item.objects.all())

    class Meta:
        model = UnitCost
        fields = ["id", "item", "cost", "created_at", "updated_at"]


class UnitCostCreateUpdateSerializer(serializers.ModelSerializer):
    item = serializers.SlugRelatedField(
        slug_field="code",
        queryset=Item.objects.all(),
        validators=[UniqueValidator(queryset=UnitCost.objects.all(), message="この品目の標準単価は既に登録されています。")],
    )

    class Meta:
        model = UnitCost
        fields = ["id", "item", "cost"]
        # 標準単価は0以上(負の単価は原価の計算を壊す)
        extra_kwargs = {"cost": {"min_value": 0}}


class BillOfMaterialSerializer(serializers.ModelSerializer):
    product = serializers.SlugRelatedField(slug_field="code", read_only=True)
    material = serializers.SlugRelatedField(slug_field="code", read_only=True)
    product_name = serializers.CharField(source="product.name", read_only=True)
    material_name = serializers.CharField(source="material.name", read_only=True)
    material_unit = serializers.CharField(source="material.unit", read_only=True)

    class Meta:
        model = BillOfMaterial
        fields = [
            "id",
            "product",
            "product_name",
            "material",
            "material_name",
            "material_unit",
            "quantity",
            "remarks",
            "created_at",
            "updated_at",
        ]


class BillOfMaterialCreateUpdateSerializer(serializers.ModelSerializer):
    product = serializers.SlugRelatedField(
        slug_field="code",
        queryset=Item.objects.filter(item_type__in=Item.PRODUCIBLE_TYPES),
        error_messages={
            "does_not_exist": "指定された親品目コードは存在しないか、製品・中間品として登録されていません。"
        },
    )
    material = serializers.SlugRelatedField(
        slug_field="code",
        queryset=Item.objects.filter(item_type__in=Item.CONSUMABLE_TYPES),
        error_messages={
            "does_not_exist": lazy_terms("指定された部品コードは存在しないか、部品・中間品として登録されていません。")
        },
    )

    class Meta:
        model = BillOfMaterial
        fields = ["id", "product", "material", "quantity", "remarks"]
        validators = [
            UniqueTogetherValidator(
                queryset=BillOfMaterial.objects.all(),
                fields=["product", "material"],
                message="この製品には、この使用部品が既に登録されています。",
            )
        ]

    def validate_quantity(self, value):
        if value <= 0:
            raise serializers.ValidationError("所要数量は0より大きい値を入力してください。")
        return value

    def validate(self, attrs):
        product = attrs.get("product", getattr(self.instance, "product", None))
        material = attrs.get("material", getattr(self.instance, "material", None))
        if product and material and creates_cycle(product.code, material.code, getattr(self.instance, "pk", None)):
            raise serializers.ValidationError(
                f"{material.code} は {product.code} を構成に含むため、{product.code} の部品にできません(循環参照)。"
            )
        return attrs


class StockPurposeSerializer(serializers.ModelSerializer):
    class Meta:
        model = StockPurpose
        fields = ["id", "code", "name", "is_active"]
        extra_kwargs = {
            "code": {
                "validators": [
                    UniqueValidator(queryset=StockPurpose.objects.all(), message="この用途コードは既に使用されています。")
                ],
            },
        }

    def get_fields(self):
        # code は Inventory 等から to_field 経由でFK参照されているため、作成後の変更は不可にする。
        fields = super().get_fields()
        if self.instance is not None:
            fields["code"].read_only = True
        return fields


class WorkCalendarSettingSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkCalendarSetting
        fields = WorkCalendarSetting.WEEKDAY_FIELDS


class WorkCalendarDaySerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkCalendarDay
        fields = ["id", "date", "is_workday", "note"]
        extra_kwargs = {
            "date": {
                "validators": [
                    UniqueValidator(queryset=WorkCalendarDay.objects.all(), message="この日付は既に登録されています。")
                ],
            },
        }
