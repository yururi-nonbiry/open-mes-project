"""
在庫(Inventory)の数量・引当を変更する業務処理。

在庫の増減は必ず行ロック(select_for_update)を取得したトランザクション内で行い、入出庫履歴
(StockMovement)を併せて記録する。Inventory.reserved は品番+倉庫(+棚番)単位のプールで
「どの受注・材料引当の分か」を区別しないため、同一品番+倉庫の棚をまとめて扱うヘルパーを提供し、
inventory/production の両アプリから利用する。
"""

import logging

from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone

from base.exceptions import DomainServiceError
from base.feature_settings import apply_terms
from base.responses import INTERNAL_ERROR_MESSAGE, validation_error_body
from master.models import Item, StockPurpose, Warehouse

from .models import Inventory, PurchaseOrder, Receipt, SalesOrder, StockMovement
from .serializers import PurchaseOrderSerializer

logger = logging.getLogger(__name__)


class InventoryServiceError(DomainServiceError):
    """在庫の業務エラー。ビューで status_code のHTTPレスポンスに変換する(捕まえ損ねても例外ハンドラが変換する)。"""


class MixedPurposeWarning(InventoryServiceError):
    """同じ棚に、同一品番で用途の違う在庫が混在する操作への警告。confirm_mixed_purpose=True で続行できる。"""

    code = "mixed_purpose"

    def __init__(self, message):
        super().__init__(message, status_code=409)


def check_mixed_purpose(part_number, warehouse, location, purpose, confirm=False, deduct=None):
    """
    指定の棚(倉庫+棚番)に、同一品番で purpose 以外の用途(汎用を含む)の在庫があれば警告を送出する。
    棚番が空の場合は棚を特定できないため確認しない。confirm=True なら確認済みとして何もしない。
    deduct=(在庫pk, 数量) は、その行から数量を差し引いた後の状態で判定する(用途変更用)。
    """
    if confirm or not location:
        return
    purpose = purpose or None
    labels = []
    for row in Inventory.objects.filter(
        part_number_rel_id=part_number, warehouse_rel_id=warehouse, location=location
    ).order_by("purpose_rel_id"):
        qty = row.quantity - (deduct[1] if deduct and row.pk == deduct[0] else 0)
        if qty > 0 and row.purpose != purpose:
            labels.append(f"{row.purpose or '汎用'} {qty}個")
    if labels:
        raise MixedPurposeWarning(
            f"棚 {warehouse} / {location} には、同じ品番 {part_number} で用途の異なる在庫があります"
            f"（{'、'.join(labels)}）。用途の違う部品が同じ棚に混在しますが、続行しますか？"
        )


# --- 棚(ロケーション)をまたいだ在庫操作のヘルパー ---


def lock_inventory_rows(part_number, warehouse, purpose=None):
    """
    品番+倉庫の使用対象の棚の在庫を行ロックし、並べて返す。
    使用対象は「指定した用途の在庫」と「汎用(用途なし)の在庫」で、他の用途の在庫は含めない
    (purpose が空なら汎用のみ)。指定した用途の在庫を先に、その中では入庫が古い順(FIFO)に並べる。
    first_received_at が無い既存行は末尾に回し、棚番をタイブレークに使う。
    """
    purpose = purpose or None
    queryset = Inventory.objects.select_for_update().filter(part_number_rel_id=part_number, warehouse_rel_id=warehouse)
    if purpose:
        queryset = queryset.filter(Q(purpose_rel_id=purpose) | Q(purpose_rel__isnull=True))
    else:
        queryset = queryset.filter(purpose_rel__isnull=True)
    return list(
        queryset.order_by(
            F("purpose_rel_id").asc(nulls_last=True), F("first_received_at").asc(nulls_last=True), "location"
        )
    )


_PURPOSE_OF_SOURCE = object()


def get_or_create_locked_inventory(part_number, warehouse, location="", purpose=None):
    """
    品番+倉庫+棚番+用途の在庫を行ロックして取得する。無ければ数量0で作成する。
    purpose が None/空の場合は汎用(用途なし)の在庫を対象にする。
    """
    location = location or ""
    purpose = purpose or None
    lookup = {
        "part_number_rel_id": part_number,
        "warehouse_rel_id": warehouse,
        "location": location,
        "purpose_rel_id": purpose,
    }
    try:
        return Inventory.objects.select_for_update().get(**lookup)
    except Inventory.DoesNotExist:
        pass
    try:
        # 同じ在庫行を同時に作成した場合は一意制約違反になる。セーブポイントで包み、外側の処理を巻き込まずに
        # 先に作られた行を取り直す(在庫行の一意制約以外の違反は取り直せないため、そのまま送出する)
        with transaction.atomic():
            return Inventory.objects.create(
                part_number=part_number, warehouse=warehouse, location=location, purpose=purpose, quantity=0
            )
    except IntegrityError:
        row = Inventory.objects.select_for_update().filter(**lookup).first()
        if row is None:
            raise
        return row


def lock_source_and_target(source_pk, warehouse, location, purpose=_PURPOSE_OF_SOURCE):
    """
    移動元の在庫と、同じ品番の移動先(倉庫・棚番・用途)の在庫を行ロックして (移動元, 移動先) を返す。
    移動先が無ければ作成する。2行は主キーの順にまとめてロックし、逆向きの移動を同時に行っても
    ロックの順序が食い違ってデッドロックしないようにする。transaction.atomic() の中で呼ぶ。
    """
    source = Inventory.objects.get(pk=source_pk)
    target_purpose = source.purpose if purpose is _PURPOSE_OF_SOURCE else purpose
    # 行ロックは取らずに移動先の行を用意し(無ければ作成)、その後に2行を主キー順にロックする
    target_pk = get_or_create_inventory_row(source.part_number, warehouse, location, target_purpose).pk
    locked = Inventory.objects.select_for_update().filter(pk__in=[source_pk, target_pk]).order_by("pk")
    rows = {row.pk: row for row in locked}
    return rows[source_pk], rows[target_pk]


def get_or_create_inventory_row(part_number, warehouse, location="", purpose=None):
    """品番+倉庫+棚番+用途の在庫を(行ロックせずに)取得し、無ければ数量0で作成する。同時作成にも対応する。"""
    location = location or ""
    purpose = purpose or None
    lookup = {
        "part_number_rel_id": part_number,
        "warehouse_rel_id": warehouse,
        "location": location,
        "purpose_rel_id": purpose,
    }
    row = Inventory.objects.filter(**lookup).first()
    if row is not None:
        return row
    try:
        with transaction.atomic():
            return Inventory.objects.create(
                part_number=part_number, warehouse=warehouse, location=location, purpose=purpose, quantity=0
            )
    except IntegrityError:
        row = Inventory.objects.filter(**lookup).first()
        if row is None:
            raise
        return row


def reserve_fifo(rows, quantity):
    """
    引当可能な棚から入庫が古い順に quantity を引き当てる(reserved を加算、保存まで行う)。
    呼び出し側で合計の利用可能数を確認済みであること。棚ごとの引当数の内訳を返す。
    """
    remaining = quantity
    consumed = []
    for row in rows:
        if remaining <= 0:
            break
        take = min(row.available_quantity, remaining)
        if take <= 0:
            continue
        row.reserved += take
        row.save()
        remaining -= take
        consumed.append({"location": row.location, "reserved_quantity": take})
    return consumed


def consume_fifo(rows, quantity):
    """
    入庫が古い順に物理在庫(quantity)を quantity 分消費する(保存はしない)。
    棚ごとの (row, 消費数) のリストを返す。
    """
    remaining = quantity
    consumed = []
    for row in rows:
        if remaining <= 0:
            break
        take = min(row.quantity, remaining)
        if take <= 0:
            continue
        row.quantity -= take
        remaining -= take
        consumed.append((row, take))
    return consumed


def release_reserved_fifo(rows, quantity):
    """引当(reserved)を入庫が古い順に最大 quantity 分解放する(保存はしない)。解放した数量を返す。"""
    remaining = quantity
    for row in rows:
        if remaining <= 0:
            break
        release = min(row.reserved, remaining)
        if release <= 0:
            continue
        row.reserved -= release
        remaining -= release
    return quantity - remaining


def rebalance_reserved(rows):
    """
    引当(reserved)が物理在庫(quantity)を超えている棚から、余裕のある棚へ超過分を付け替える。

    Inventory.reserved は品番+倉庫内でどの棚の在庫を引き当てているかを区別しないプールのため、
    入庫が古い順の出庫で引当のある棚の在庫が先に減った場合でも、同じ品番+倉庫の他の棚に
    付け替えることで「各棚で quantity >= reserved」を保つ(棚ごとの available_quantity が
    実態より多く見えて過剰引当されるのを防ぐ)。保存は呼び出し側で行う。
    """
    excess = 0
    for row in rows:
        if row.reserved > row.quantity:
            excess += row.reserved - row.quantity
            row.reserved = row.quantity
    for row in rows:
        if excess <= 0:
            break
        room = row.quantity - row.reserved
        if room <= 0:
            continue
        moved = min(room, excess)
        row.reserved += moved
        excess -= moved


def save_rows(rows):
    for row in rows:
        row.save()


def consume_stock(rows, quantity, own_reserved=0):
    """
    品番+倉庫の棚(rows、行ロック済み・FIFO順)から quantity を出庫する。

    - 出庫可能数は「物理在庫 - 他者の引当(= 引当合計 - own_reserved)」。不足時は
      InventoryServiceError を送出し、どの棚も変更しない。
    - 物理在庫は入庫が古い順に消費し、自身の引当分(own_reserved と quantity の小さい方)を解放した上で、
      棚間で引当を付け替えて各棚で quantity >= reserved を保ち、保存する。

    棚ごとの (row, 出庫数) のリストと、解放した引当数を返す。
    """
    total_quantity = sum(row.quantity for row in rows)
    total_reserved = sum(row.reserved for row in rows)
    own_reserved = min(own_reserved, total_reserved)
    others_reserved = total_reserved - own_reserved
    shippable_quantity = max(0, total_quantity - others_reserved)
    if shippable_quantity < quantity:
        raise InventoryServiceError(
            apply_terms(
                f"実在庫: {total_quantity}, 他の引当: {others_reserved}, "
                f"出庫可能: {shippable_quantity}, 要求: {quantity}。"
            )
        )
    consumed = consume_fifo(rows, quantity)
    released = release_reserved_fifo(rows, min(own_reserved, quantity))
    rebalance_reserved(rows)
    save_rows(rows)
    return consumed, released


def add_stock(part_number, warehouse, quantity, reserved=0, purpose=None):
    """
    品番+倉庫に在庫(と引当)を戻す・追加する。棚の指定が無い処理(生産完了入庫・材料の戻し等)向けで、
    棚番なし("")の在庫があればそこへ、無ければ入庫が古い棚へ、棚が1つも無ければ棚番なしで作成して加算する。
    戻し先は指定した用途(空は汎用)の在庫に限り、別の用途の在庫を増やさない。
    """
    purpose = purpose or None
    rows = [row for row in lock_inventory_rows(part_number, warehouse, purpose) if row.purpose == purpose]
    target = next((row for row in rows if row.location == ""), None) or (rows[0] if rows else None)
    if target is None:
        target = get_or_create_locked_inventory(part_number, warehouse, "", purpose=purpose)
    target.quantity += quantity
    target.reserved += reserved
    target.save()
    return target


def _operator_or_none(user):
    return user if user is not None and user.is_authenticated else None


# --- 在庫の棚移動・調整 ---


def move_inventory(source_pk, quantity, target_warehouse, target_location, user, confirm_mixed_purpose=False):
    target_location = target_location or ""
    if not target_warehouse:
        raise InventoryServiceError("移動先倉庫は必須です。")
    if not Warehouse.objects.filter(warehouse_number=target_warehouse).exists():
        raise InventoryServiceError(f"移動先倉庫 '{target_warehouse}' が存在しません。")
    if quantity <= 0:
        raise InventoryServiceError("移動数量は1以上である必要があります。")

    with transaction.atomic():
        # 移動元・移動先の行ロックを取得した上で最新の状態を再取得する(同時実行によるロストアップデート・デッドロック防止)
        source = Inventory.objects.get(pk=source_pk)
        if source.warehouse == target_warehouse and (source.location or "") == target_location:
            raise InventoryServiceError("移動元と移動先が同じです。")
        source, target = lock_source_and_target(source_pk, target_warehouse, target_location)

        available_to_move = source.quantity - source.reserved
        if quantity > available_to_move:
            raise InventoryServiceError(
                f"移動数量が利用可能在庫数(引当済みを除く)を超えています。利用可能: {available_to_move}"
            )

        check_mixed_purpose(
            source.part_number, target_warehouse, target_location, source.purpose, confirm_mixed_purpose
        )

        source.quantity -= quantity
        source.save()
        target.quantity += quantity
        target.save()

        operator = _operator_or_none(user)
        StockMovement.objects.create(
            part_number=source.part_number,
            movement_type=StockMovement.MovementType.OUTGOING,
            quantity=quantity,
            warehouse=source.warehouse,
            location=source.location,
            purpose=source.purpose,
            description=f"棚番移動: {target_warehouse} の {target_location} へ",
            operator=operator,
        )
        StockMovement.objects.create(
            part_number=source.part_number,
            movement_type=StockMovement.MovementType.INCOMING,
            quantity=quantity,
            warehouse=target_warehouse,
            location=target_location,
            purpose=source.purpose,
            description=f"棚番移動: {source.warehouse} の {source.location} から",
            operator=operator,
        )


def change_inventory_purpose(source_pk, quantity, new_purpose, reason, user, confirm_mixed_purpose=False):
    """
    在庫の用途を変更する(指定数量を、同じ品番・倉庫・棚の別用途の在庫へ移す)。
    new_purpose が空の場合は汎用への切り替え。移し先に同じ用途の在庫があれば合算する。
    引当済みの数量は動かせない。変更前後の用途を入出庫履歴に記録する。
    """
    new_purpose = (new_purpose or "").strip() or None
    reason = (reason or "").strip()
    if quantity <= 0:
        raise InventoryServiceError("変更する数量は1以上である必要があります。")
    if new_purpose and not StockPurpose.objects.filter(code=new_purpose, is_active=True).exists():
        raise InventoryServiceError(f"用途 '{new_purpose}' が存在しないか、無効です。")

    with transaction.atomic():
        # 変更元・変更先の行ロックを取得した上で最新の状態を再取得する(同時実行によるロストアップデート・デッドロック防止)
        source = Inventory.objects.get(pk=source_pk)
        if source.purpose == new_purpose:
            raise InventoryServiceError("変更前と変更後の用途が同じです。")
        source, target = lock_source_and_target(source_pk, source.warehouse, source.location, new_purpose)

        available = source.quantity - source.reserved
        if quantity > available:
            raise InventoryServiceError(
                f"変更数量が利用可能在庫数(引当済みを除く)を超えています。利用可能: {available}"
            )

        check_mixed_purpose(
            source.part_number,
            source.warehouse,
            source.location,
            new_purpose,
            confirm_mixed_purpose,
            deduct=(source.pk, quantity),
        )

        if target.quantity == 0 and target.reserved == 0:
            # 新規(または空)の行は、元の在庫の入庫日時・有効/引当可能フラグを引き継ぐ(FIFO順を崩さないため)
            target.first_received_at = source.first_received_at or target.first_received_at
            target.is_active = source.is_active
            target.is_allocatable = source.is_allocatable
        elif source.first_received_at and (
            target.first_received_at is None or source.first_received_at < target.first_received_at
        ):
            target.first_received_at = source.first_received_at

        source.quantity -= quantity
        source.save()
        target.quantity += quantity
        target.save()

        old_label = source.purpose or "汎用"
        new_label = new_purpose or "汎用"
        description = f"用途変更: {old_label} → {new_label}" + (f"（理由: {reason}）" if reason else "")
        operator = _operator_or_none(user)
        StockMovement.objects.create(
            part_number=source.part_number,
            movement_type=StockMovement.MovementType.OUTGOING,
            quantity=quantity,
            warehouse=source.warehouse,
            location=source.location,
            purpose=source.purpose,
            reference_document="用途変更",
            description=description,
            operator=operator,
        )
        StockMovement.objects.create(
            part_number=source.part_number,
            movement_type=StockMovement.MovementType.INCOMING,
            quantity=quantity,
            warehouse=source.warehouse,
            location=source.location,
            purpose=new_purpose,
            reference_document="用途変更",
            description=description,
            operator=operator,
        )
        return target


def adjust_inventory(inventory_pk, new_quantity, new_location, user, confirm_mixed_purpose=False):
    """在庫数量(と棚番)を直接調整し、差分を入庫/出庫として履歴に記録する。"""
    with transaction.atomic():
        inventory = Inventory.objects.select_for_update().get(pk=inventory_pk)

        if new_quantity < 0:
            raise InventoryServiceError("数量は0以上で指定してください。")

        if new_quantity < inventory.reserved:
            raise InventoryServiceError(
                f"調整後の数量({new_quantity})は引当済数量({inventory.reserved})以上である必要があります。"
            )

        if new_location is not None and new_location != inventory.location and new_quantity > 0:
            check_mixed_purpose(
                inventory.part_number, inventory.warehouse, new_location, inventory.purpose, confirm_mixed_purpose
            )

        old_quantity = inventory.quantity
        diff = new_quantity - old_quantity

        inventory.quantity = new_quantity
        if new_location is not None:
            inventory.location = new_location
        inventory.save()

        if diff != 0:
            StockMovement.objects.create(
                part_number=inventory.part_number,
                movement_type=(
                    StockMovement.MovementType.INCOMING if diff > 0 else StockMovement.MovementType.OUTGOING
                ),
                quantity=abs(diff),
                warehouse=inventory.warehouse,
                location=inventory.location,
                purpose=inventory.purpose,
                description=f"在庫調整: {old_quantity} -> {new_quantity}",
                operator=_operator_or_none(user),
            )


# --- 入庫 ---


_UNSET = object()


def resolve_receipt_destination(po, warehouse, location):
    """
    入庫倉庫・棚番を 入庫時の指定 → 発注 → 品番マスタのデフォルト の順で決める。
    棚番は、指定が無い(None)場合だけ補い、空文字の指定は「棚番なし」としてそのまま使う。
    発注の棚番は入庫倉庫が発注の倉庫と同じ(または発注に倉庫が無い)場合だけ、品番マスタのデフォルト入庫棚番は
    入庫倉庫が品番マスタのデフォルト入庫倉庫と同じ(または未登録)の場合だけ使う(別倉庫の棚番を当てはめないため)。
    """
    item = po.part_number_rel
    warehouse = warehouse or po.warehouse or (item.default_warehouse if item else None) or None
    if location is None:
        po_location = po.location if not po.warehouse or po.warehouse == warehouse else ""
        location = po_location or item_default_location_for(item, warehouse)
    return warehouse, location


def item_default_location_for(item, warehouse):
    """
    品番マスタのデフォルト入庫棚番を、warehouse へ入庫する場合に使えるなら返す(使えなければ "")。
    登録が複数ある場合は、主(先頭)から順に最初に使えるものを返す。
    倉庫が登録されている場所は、warehouse と異なる場合は別倉庫の棚番になるため使わない(倉庫の登録が無い場所は使える)。
    """
    if item is None:
        return ""
    for entry in item.default_locations:
        if not entry["warehouse"] or entry["warehouse"] == warehouse:
            return entry["location"]
    return ""


def receive_purchase_order(
    purchase_order_id, received_quantity, warehouse, location, user, purpose=_UNSET, confirm_mixed_purpose=False
):
    """
    発注に対する入庫処理。入庫実績の作成・在庫計上・入出庫履歴の記録・発注ステータス更新を行う。
    """
    if received_quantity <= 0:
        raise InventoryServiceError("入庫数量は正の整数である必要があります。")

    with transaction.atomic():
        try:
            po = PurchaseOrder.objects.select_for_update().get(pk=purchase_order_id)
        except (PurchaseOrder.DoesNotExist, ValueError, ValidationError):
            raise InventoryServiceError("指定された発注が見つかりません。", status_code=404) from None

        if po.status == PurchaseOrder.Status.CANCELED:
            raise InventoryServiceError(f"発注 {po.order_number} はキャンセルされているため入庫できません。")
        if po.quantity is None:
            raise InventoryServiceError("この発注には発注数量が設定されていないため、入庫処理ができません。")
        # 在庫計上には品番が必須
        if not po.part_number:
            raise InventoryServiceError("この発注には品番が設定されていないため、入庫処理（在庫計上）ができません。")

        remaining_quantity = po.quantity - po.received_quantity
        if received_quantity > remaining_quantity:
            raise InventoryServiceError(f"入庫数量が残数量({remaining_quantity})を超えています。")

        # 入庫倉庫・棚番は 入庫時の指定 → 発注 → 品番マスタのデフォルト の順で補う
        warehouse, location = resolve_receipt_destination(po, warehouse, location)
        if not warehouse:
            raise InventoryServiceError("入庫倉庫が指定されていません。")
        if not Warehouse.objects.filter(warehouse_number=warehouse).exists():
            raise InventoryServiceError(f"入庫倉庫 '{warehouse}' が存在しません。")

        # 用途は入庫時の指定を優先し、無ければ発注の用途を引き継ぐ(どちらも無ければ汎用)
        # (purpose を空文字で明示した場合は、発注に用途があっても汎用として入庫する)
        purpose = (po.purpose if purpose is _UNSET else purpose) or None
        if purpose and not StockPurpose.objects.filter(code=purpose, is_active=True).exists():
            raise InventoryServiceError(f"用途 '{purpose}' が存在しないか、無効です。")

        check_mixed_purpose(po.part_number, warehouse, location, purpose, confirm_mixed_purpose)

        operator = _operator_or_none(user)
        Receipt.objects.create(
            purchase_order=po,
            received_quantity=received_quantity,
            received_date=timezone.now(),
            warehouse=warehouse,
            location=location,
            purpose=purpose,
            operator=operator,
        )

        inventory = get_or_create_locked_inventory(po.part_number, warehouse, location, purpose=purpose)
        inventory.quantity += received_quantity
        inventory.save()

        StockMovement.objects.create(
            part_number=po.part_number,
            movement_type=StockMovement.MovementType.INCOMING,
            quantity=received_quantity,
            warehouse=warehouse,
            location=location,
            purpose=purpose,
            reference_document=f"PO: {po.order_number}",
            description=f"発注番号 {po.order_number} の入庫",
            operator=operator,
        )

        po.received_quantity += received_quantity
        if po.received_quantity >= po.quantity:
            po.status = PurchaseOrder.Status.FULLY_RECEIVED
        else:
            po.status = PurchaseOrder.Status.PARTIALLY_RECEIVED
        po.save()
        return po


def _receipt_status(po):
    if po.received_quantity <= 0:
        return PurchaseOrder.Status.PENDING
    if po.received_quantity >= (po.quantity or 0):
        return PurchaseOrder.Status.FULLY_RECEIVED
    return PurchaseOrder.Status.PARTIALLY_RECEIVED


def _change_receipt_quantity(receipt_pk, new_quantity, user, cancel):
    """
    入庫実績の数量を new_quantity に変更する(cancel なら入庫を取り消して実績を削除する)。
    在庫・発注の入庫済数量・状態を整合させ、差分を入出庫履歴に記録する。
    """
    label = "入庫取消" if cancel else "入庫数量修正"
    with transaction.atomic():
        try:
            receipt = Receipt.objects.select_for_update().get(pk=receipt_pk)
        except (Receipt.DoesNotExist, ValueError, ValidationError):
            raise InventoryServiceError("指定された入庫実績が見つかりません。", status_code=404) from None
        po = PurchaseOrder.objects.select_for_update().get(pk=receipt.purchase_order_id)
        if po.status == PurchaseOrder.Status.CANCELED:
            raise InventoryServiceError(f"発注 {po.order_number} はキャンセルされているため変更できません。")

        old_quantity = receipt.received_quantity
        diff = new_quantity - old_quantity
        if diff == 0:
            return po
        if diff > 0 and po.received_quantity + diff > (po.quantity or 0):
            raise InventoryServiceError(
                f"修正後の入庫数量が発注数量({po.quantity})を超えます(残数量: {po.quantity - po.received_quantity})。"
            )

        warehouse, location, purpose = receipt.warehouse, receipt.location or "", receipt.purpose or None
        if diff > 0:
            inventory = get_or_create_locked_inventory(po.part_number, warehouse, location, purpose=purpose)
            inventory.quantity += diff
        else:
            inventory = Inventory.objects.select_for_update().filter(
                part_number_rel_id=po.part_number,
                warehouse_rel_id=warehouse,
                location=location,
                purpose_rel_id=purpose,
            ).first()
            available = (inventory.quantity - inventory.reserved) if inventory else 0
            if available < -diff:
                raise InventoryServiceError(
                    f"入庫先の棚({warehouse} / {location or '棚番なし'})の在庫が足りないため{label}できません"
                    f"(引当を除く在庫: {available}, 戻す数量: {-diff})。移動・出庫・引当済みの場合は先に解消してください。"
                )
            inventory.quantity += diff
        inventory.save()

        StockMovement.objects.create(
            part_number=po.part_number,
            movement_type=StockMovement.MovementType.INCOMING if diff > 0 else StockMovement.MovementType.OUTGOING,
            quantity=abs(diff),
            warehouse=warehouse,
            location=location,
            purpose=purpose,
            reference_document=f"PO: {po.order_number}",
            description=f"発注番号 {po.order_number} の{label}: {old_quantity} -> {new_quantity}",
            operator=_operator_or_none(user),
        )

        po.received_quantity += diff
        po.status = _receipt_status(po)
        po.save()
        if cancel:
            receipt.delete()
        else:
            receipt.received_quantity = new_quantity
            receipt.save()
        return po


def adjust_receipt_quantity(receipt_pk, new_quantity, user):
    """入庫実績の数量を修正する(在庫・発注の入庫済数量も同じだけ増減する)。"""
    if new_quantity <= 0:
        raise InventoryServiceError("入庫数量は正の整数である必要があります。取り消す場合は入庫取消を使用してください。")
    return _change_receipt_quantity(receipt_pk, new_quantity, user, cancel=False)


def cancel_receipt(receipt_pk, user):
    """入庫を取り消す(在庫を戻し、入庫実績を削除して発注の入庫済数量・状態を戻す)。"""
    return _change_receipt_quantity(receipt_pk, 0, user, cancel=True)


def register_item_default_location(part_number, warehouse, location):
    """
    品番マスタのデフォルト入庫棚番が未登録の場合に限り、入庫した棚番(と未登録ならデフォルト倉庫)を登録する。
    既に登録済みの場合は上書きしない。登録した場合は True を返す。
    """
    if not (part_number and location):
        return False
    item = Item.objects.filter(code=part_number).first()
    if item is None or item.default_location or item.extra_default_locations.exists():
        return False
    item.default_location = location
    update_fields = ["default_location"]
    if warehouse and not item.default_warehouse:
        item.default_warehouse = warehouse
        update_fields.append("default_warehouse_rel")
    item.save(update_fields=update_fields)
    return True


# --- 入庫予定の一括登録・更新(外部連携) ---

PURCHASE_ORDER_BULK_UPSERT_MAX = 500

# 一括登録・更新で変更できるステータス(キャンセルとキャンセル取り消しのみ。入庫系は process-receipt で扱う)
BULK_UPSERT_STATUSES = (PurchaseOrder.Status.CANCELED, PurchaseOrder.Status.PENDING)


class _RowError(Exception):
    def __init__(self, body):
        super().__init__(body.get("error"))
        self.body = body


def _field_error(field, message):
    return _RowError({"error": message, "errors": {field: [message]}})


def _apply_bulk_status(po, new_status):
    """キャンセル/キャンセル取り消しを反映する。変更がなければ何もしない。"""
    if new_status == PurchaseOrder.Status.CANCELED:
        if po.status == PurchaseOrder.Status.CANCELED:
            return
        if po.received_quantity > 0:
            raise _field_error("status", f"発注 {po.order_number} は入庫済数量があるためキャンセルできません。")
        po.status = PurchaseOrder.Status.CANCELED
        po.save(update_fields=["status"])
    elif po.status == PurchaseOrder.Status.CANCELED:
        # キャンセル取り消し。通常は入庫済数量0なので未入庫に戻るが、管理画面等で入庫後にキャンセルされた場合も考慮する
        if po.received_quantity <= 0:
            po.status = PurchaseOrder.Status.PENDING
        elif po.quantity is not None and po.received_quantity >= po.quantity:
            po.status = PurchaseOrder.Status.FULLY_RECEIVED
        else:
            po.status = PurchaseOrder.Status.PARTIALLY_RECEIVED
        po.save(update_fields=["status"])
    # キャンセルされていない入庫予定への pending 指定は、入庫の進捗を巻き戻さないよう無視する


def _upsert_purchase_order_row(row):
    """1件分の登録・更新。成功時は (結果種別, 入庫予定) を返し、失敗時は _RowError を送出する。"""
    if not isinstance(row, dict):
        raise _RowError({"error": "各要素はオブジェクトである必要があります。"})
    order_number = row.get("order_number")
    if not isinstance(order_number, str) or not order_number.strip():
        raise _field_error("order_number", "発注番号は必須です。")
    order_number = order_number.strip()
    allow_create = row.get("allow_create") is True
    new_status = row.get("status")
    if new_status is not None and new_status not in BULK_UPSERT_STATUSES:
        raise _field_error("status", "ステータスに指定できるのは canceled または pending のみです。")

    data = {key: value for key, value in row.items() if key not in ("allow_create", "status")}
    data["order_number"] = order_number

    with transaction.atomic():
        po = PurchaseOrder.objects.select_for_update().filter(order_number=order_number).first()
        if po is None:
            if not allow_create:
                raise _field_error("order_number", f"発注番号 {order_number} の入庫予定が見つかりません。")
            serializer = PurchaseOrderSerializer(data=data)
            result = "created"
        else:
            # 送られた項目だけを更新する(省略した項目は今の値を残す)
            serializer = PurchaseOrderSerializer(po, data=data, partial=True)
            result = "updated"
        if not serializer.is_valid():
            raise _RowError(validation_error_body(serializer.errors))
        po = serializer.save()
        if new_status is not None:
            _apply_bulk_status(po, new_status)
    return result, po


def bulk_upsert_purchase_orders(rows):
    """
    入庫予定を発注番号をキーに一括で登録・更新する。
    1件ずつ別のトランザクションで反映し、失敗した件があってもほかの件は取り消さない。
    新規登録は allow_create=true の行だけ行う。結果は送られた順に1件ずつ返す。
    """
    results = []
    for index, row in enumerate(rows):
        order_number = row.get("order_number") if isinstance(row, dict) else None
        entry = {"index": index, "order_number": order_number}
        try:
            result, po = _upsert_purchase_order_row(row)
        except _RowError as exc:
            entry.update(result="error", **exc.body)
        except IntegrityError:
            # 同じ発注番号の同時登録など
            entry.update(result="error", error="発注番号が重複しているため登録できませんでした。")
        except Exception:
            logger.exception("入庫予定の一括登録・更新で想定外のエラー(発注番号: %s)", order_number)
            entry.update(result="error", error=INTERNAL_ERROR_MESSAGE)
        else:
            entry.update(result=result, id=str(po.id), status=po.status)
        results.append(entry)
    return results


# --- 受注の引当・出庫 ---


def _reserved_prefix_error():
    return InventoryServiceError(
        apply_terms(f"'{SalesOrder.INTERNAL_ORDER_PREFIX}' で始まる受注番号は生産計画の部品引当用に予約されています。")
    )


def internal_order_error(sales_order):
    return InventoryServiceError(
        apply_terms(
            f"受注 {sales_order.order_number} は生産計画の部品引当用の内部受注のため、"
            "ここでは変更・出庫できません。順立て（部品引当）画面から操作してください。"
        )
    )


def _parse_allocation_item(alloc_item_data):
    part_number = alloc_item_data.get("part_number")
    warehouse = alloc_item_data.get("warehouse")
    quantity = alloc_item_data.get("quantity_to_reserve")
    if not part_number or not warehouse or quantity is None:
        raise InventoryServiceError(f"引当データが不正です: {alloc_item_data}")
    try:
        quantity = int(quantity)
    except (TypeError, ValueError):
        raise InventoryServiceError(f"引当数量が不正です: {alloc_item_data}") from None
    if quantity <= 0:
        raise InventoryServiceError(f"引当数量は1以上である必要があります: {alloc_item_data}")
    return part_number, warehouse, quantity


def allocate_sales_order(sales_order_ref, allocations_data, purpose=_UNSET):
    """
    受注に対して在庫を引き当てる(Inventory.reserved を加算し、受注が無ければ作成する)。
    同一品番+倉庫で棚をまたいで在庫が分散している場合は、入庫が古い順に複数の棚から引き当てる。
    """
    if not sales_order_ref or not isinstance(allocations_data, list) or not allocations_data:
        raise InventoryServiceError("sales_order_reference と allocations(1件以上)は必須です。")
    if str(sales_order_ref).startswith(SalesOrder.INTERNAL_ORDER_PREFIX):
        raise _reserved_prefix_error()

    if purpose is not _UNSET:
        purpose = (purpose or "").strip() or None
        if purpose and not StockPurpose.objects.filter(code=purpose, is_active=True).exists():
            raise InventoryServiceError(f"用途 '{purpose}' が存在しないか、無効です。")

    summary = []
    sales_order = None
    with transaction.atomic():
        for alloc_item_data in allocations_data:
            part_number, warehouse, quantity_to_reserve = _parse_allocation_item(alloc_item_data)

            # 既存の受注はその用途で引き当てる(用途を指定した場合は一致が必要)。新規受注は指定した用途で作成する。
            # 受注 → 在庫 の順にロックする(出庫・削除と同じ順にして、同時実行でのデッドロックを防ぐ)
            existing_order = SalesOrder.objects.select_for_update().filter(order_number=sales_order_ref).first()
            if existing_order is not None:
                if purpose is not _UNSET and purpose != existing_order.purpose:
                    raise InventoryServiceError(
                        f"受注 '{sales_order_ref}' の用途は '{existing_order.purpose or '汎用'}' のため、"
                        f"用途 '{purpose or '汎用'}' では引当できません。"
                    )
                order_purpose = existing_order.purpose
            else:
                order_purpose = None if purpose is _UNSET else purpose

            inventory_rows = lock_inventory_rows(part_number, warehouse, order_purpose)
            if not inventory_rows:
                raise InventoryServiceError(f"在庫が見つかりません: 品番'{part_number}' 倉庫'{warehouse}'。")

            eligible_rows = [row for row in inventory_rows if row.is_active and row.is_allocatable]
            if not eligible_rows:
                raise InventoryServiceError(
                    f"在庫が有効または引当可能ではありません: 品番'{part_number}' 倉庫'{warehouse}'。"
                )

            total_available = sum(row.available_quantity for row in eligible_rows)
            if total_available < quantity_to_reserve:
                raise InventoryServiceError(
                    f"利用可能在庫が不足しています: 品番'{part_number}' 倉庫'{warehouse}'。"
                    f"必要数: {quantity_to_reserve}, 利用可能: {total_available}"
                )

            locations_consumed = reserve_fifo(eligible_rows, quantity_to_reserve)

            sales_order, so_created = SalesOrder.objects.select_for_update().get_or_create(
                order_number=sales_order_ref,
                defaults={
                    "item": part_number,
                    "quantity": quantity_to_reserve,
                    "warehouse": warehouse,
                    "purpose": order_purpose,
                    "status": SalesOrder.Status.PENDING,
                },
            )
            if not so_created and (sales_order.item != part_number or sales_order.warehouse != warehouse):
                raise InventoryServiceError(
                    f"受注 '{sales_order_ref}' は既に異なる品目/倉庫で存在します。"
                    f"既存: 品目='{sales_order.item}', 倉庫='{sales_order.warehouse}'。"
                    f"今回: 品目='{part_number}', 倉庫='{warehouse}'。"
                )
            if sales_order.status != SalesOrder.Status.PENDING:
                raise InventoryServiceError(
                    apply_terms(f"受注 '{sales_order_ref}' は出庫済みまたはキャンセル済みのため引当できません。")
                )

            # 受注ごとの引当数量を記録する(出庫時に自身の引当分だけを解放するため)。
            # 既存受注への追加引当で出庫予定数量を超える場合は、出庫予定数量を引当に合わせて拡張する。
            sales_order.reserved_quantity = (0 if so_created else sales_order.reserved_quantity) + quantity_to_reserve
            sales_order.quantity = max(
                sales_order.quantity, sales_order.shipped_quantity + sales_order.reserved_quantity
            )
            sales_order.save()

            summary.append(
                {
                    "part_number": part_number,
                    "warehouse": warehouse,
                    "reserved_quantity": quantity_to_reserve,
                    "sales_order_created": so_created,
                    "locations_consumed": locations_consumed,
                    "new_total_reserved": sum(row.reserved for row in inventory_rows),
                    "new_available_quantity": sum(row.available_quantity for row in inventory_rows),
                }
            )
    return sales_order, summary


def issue_sales_order(order_id, quantity_to_ship, user):
    """
    受注に対する出庫。物理在庫を入庫が古い順に消費し、この受注自身の引当分のみを解放する。
    他の受注・材料引当が確保している在庫は出庫できない。
    """
    if quantity_to_ship <= 0:
        raise InventoryServiceError(apply_terms("出庫数量は0より大きい必要があります。"))

    with transaction.atomic():
        try:
            sales_order = SalesOrder.objects.select_for_update().get(id=order_id)
        except (SalesOrder.DoesNotExist, ValueError, ValidationError):
            raise InventoryServiceError(f"受注ID {order_id} が見つかりません。", status_code=404) from None

        if sales_order.is_internal:
            raise internal_order_error(sales_order)
        if sales_order.status == SalesOrder.Status.SHIPPED:
            raise InventoryServiceError(apply_terms(f"受注 {sales_order.order_number} は既に出庫済みです。"))
        if sales_order.status == SalesOrder.Status.CANCELED:
            raise InventoryServiceError(f"受注 {sales_order.order_number} はキャンセルされています。")
        if not sales_order.item or not sales_order.warehouse:
            raise InventoryServiceError(f"受注 {sales_order.order_number} に品目または倉庫が指定されていません。")
        if quantity_to_ship > sales_order.remaining_quantity:
            raise InventoryServiceError(
                apply_terms(f"出庫数量 ({quantity_to_ship}) が残数量 ({sales_order.remaining_quantity}) を超えています。")
            )

        inventory_rows = lock_inventory_rows(sales_order.item, sales_order.warehouse, sales_order.purpose)
        if not inventory_rows:
            raise InventoryServiceError(
                f"在庫記録が見つかりません: 品目 {sales_order.item}、"
                f"倉庫 {sales_order.warehouse} (受注: {sales_order.order_number})",
                status_code=404,
            )

        # issue は allocate と異なり is_allocatable は確認しない(意図的な非対称性、
        # docs/09_test_specifications/01_inventory.md の既知の懸念事項3を参照)。
        eligible_rows = [row for row in inventory_rows if row.is_active]
        if not eligible_rows:
            raise InventoryServiceError(
                f"在庫品目 {sales_order.item} (倉庫: {sales_order.warehouse}) は有効ではありません。"
            )

        # 他の受注・材料引当が確保している在庫は出庫できない。出庫する棚(物理在庫の消費元)と
        # 引当を解放する棚は必ずしも一致しないため、consume_stock が棚間で引当を付け替える。
        try:
            consumed, released = consume_stock(eligible_rows, quantity_to_ship, sales_order.reserved_quantity)
        except InventoryServiceError as e:
            raise InventoryServiceError(
                f"在庫不足: {sales_order.item} (倉庫: {sales_order.warehouse})。{e.message}"
            ) from None

        operator = _operator_or_none(user)
        for row, take in consumed:
            StockMovement.objects.create(
                part_number=sales_order.item,
                movement_type=StockMovement.MovementType.OUTGOING,
                quantity=take,
                warehouse=sales_order.warehouse,
                location=row.location,
                purpose=row.purpose,
                line=sales_order.line,
                reference_document=f"SO: {sales_order.order_number}",
                description=f"受注 {sales_order.order_number} による出庫",
                operator=operator,
            )

        sales_order.reserved_quantity -= released
        sales_order.shipped_quantity += quantity_to_ship
        if sales_order.remaining_quantity <= 0:
            sales_order.status = SalesOrder.Status.SHIPPED
        sales_order.save()
        return sales_order


# 外部連携から変更できる出庫予定のステータス(キャンセルとキャンセル取り消しのみ。出庫済みは出庫APIで扱う)
SALES_ORDER_CHANGEABLE_STATUSES = (SalesOrder.Status.CANCELED, SalesOrder.Status.PENDING)


def change_sales_order_status(sales_order_pk, new_status):
    """出庫予定のキャンセル/キャンセル取り消し。キャンセル時は受注が持っていた引当を解放する。"""
    if new_status not in SALES_ORDER_CHANGEABLE_STATUSES:
        raise InventoryServiceError("ステータスに指定できるのは canceled または pending のみです。")

    with transaction.atomic():
        sales_order = SalesOrder.objects.select_for_update().get(pk=sales_order_pk)
        if sales_order.is_internal:
            raise internal_order_error(sales_order)

        if new_status == SalesOrder.Status.CANCELED:
            if sales_order.status == SalesOrder.Status.CANCELED:
                return sales_order
            if sales_order.shipped_quantity > 0:
                raise InventoryServiceError(apply_terms(f"受注 {sales_order.order_number} は出庫済数量があるためキャンセルできません。"))
            if sales_order.reserved_quantity > 0:
                rows = lock_inventory_rows(sales_order.item, sales_order.warehouse, sales_order.purpose)
                release_reserved_fifo(rows, sales_order.reserved_quantity)
                save_rows(rows)
                sales_order.reserved_quantity = 0
            sales_order.status = SalesOrder.Status.CANCELED
            sales_order.save(update_fields=["status", "reserved_quantity"])
        elif sales_order.status == SalesOrder.Status.CANCELED:
            # キャンセル取り消し。管理画面等で出庫後にキャンセルされた場合も考慮する
            if sales_order.shipped_quantity > 0 and sales_order.remaining_quantity <= 0:
                sales_order.status = SalesOrder.Status.SHIPPED
            else:
                sales_order.status = SalesOrder.Status.PENDING
            sales_order.save(update_fields=["status"])
        # キャンセルされていない出庫予定への pending 指定は、出庫の進捗を巻き戻さないよう無視する
        return sales_order


def delete_sales_order(sales_order_pk):
    """受注を削除し、受注が持っていた引当を在庫側からも解放する。"""
    with transaction.atomic():
        sales_order = SalesOrder.objects.select_for_update().get(pk=sales_order_pk)
        if sales_order.is_internal:
            raise internal_order_error(sales_order)
        if sales_order.reserved_quantity > 0:
            rows = lock_inventory_rows(sales_order.item, sales_order.warehouse, sales_order.purpose)
            release_reserved_fifo(rows, sales_order.reserved_quantity)
            save_rows(rows)
        sales_order.delete()
