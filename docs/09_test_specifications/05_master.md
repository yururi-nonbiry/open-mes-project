# テスト仕様書: マスタ管理 (master)

## 1. 対象範囲

`backend/src/master` アプリが提供するAPI（DRF `ModelViewSet`、`master/rest_views.py`）を対象とする。

- 対象: 品目 (`Item`)、サプライヤー (`Supplier`)、倉庫 (`Warehouse`)、倉庫ロケーション (`WarehouseLocation`)、
  顧客 (`Customer`)、ワークセンター (`WorkCenter`)、標準単価 (`UnitCost`)、使用部品構成 (`BillOfMaterial`) の
  各エンドポイントと、共通の応答整形・削除時のエラーハンドリングを行う `CustomSuccessMessageMixin`。
- **範囲外（他アプリの責務）**:
  - `master`の各モデルは`code`/`warehouse_number`/`supplier_number`等の業務キーを`to_field`とする文字列FKで
    `inventory`/`production`から広く参照されているが、その参照側の整合性・カスケード挙動は各アプリの範囲
    （[01_inventory.md](./01_inventory.md), [03_production.md](./03_production.md)参照）。
  - `master/urls.py`は空（`api_urls.py`に委譲済み）、`master/views.py`も空で対象外。
  - CSVインポート機能はフロントエンド（`frontend/src/pages/DataImport.tsx`）が本アプリの標準CRUD APIを
    1行ずつ呼び出す形で実装されており、バックエンド側に専用のインポートAPI・バルク処理ロジックは
    存在しないため、既存CRUDエンドポイントのテストでカバーされる。

## 2. 前提・テスト環境

- 実行コマンド: `script/run_tests.sh master`
- テストクラスは`rest_framework.test.APITestCase`を使用し、`reverse("master_api:<basename>-list"/"-detail")`で
  URL解決する。
- 全ViewSetの`permission_classes`は`[IsAuthenticated]`で統一されており、staff/superuser等の権限区分はない。
- `CustomSuccessMessageMixin`（`base/viewsets.py`）により、list/retrieve/create/updateのレスポンスは標準のDRF形式ではなく
  `{"data": ...}`（list時は`"data"`が配列、create/updateは`"message"`も付く）でラップされる。エラー時は全API共通の
  `{"error": ..., "errors"?: ...}`形式（[API構造](../05_api.md#応答形式)参照）。またページネーションは
  設定されておらず(`list()`が独自実装で`paginate_queryset`を呼ばない)、`"data"`は常に全件のプレーンな配列。
- `master/migrations/0007_ensure_test_stub_data.py`により、テストDBにも`Item("TEST-PROD-001")`,
  `Item("TEST-PART-001")`, `Warehouse("WH-001")`, `Warehouse("FG-MAIN")`が事前投入されるため、
  テストヘルパーで同じコードを使う場合は`get_or_create`等で衝突を避ける必要がある
  （本アプリのテストでは別コードを使うことで回避）。

## 3. モデル仕様まとめ（テスト観点の根拠）

| モデル | 参照 | テスト上の要注意点 |
|---|---|---|
| `Item` | `models.py:6-39` | `code`/`name`ともに`unique=True`。`item_type`(product/material)、`provision_type`(paid/free/none, default="none")は`choices`。`default_warehouse`/`default_location`は実FKではない単なる文字列フィールド。`UnitCost`から`on_delete=PROTECT`で参照されるため削除時に`ProtectedError`が起こりうる。 |
| `Supplier` | `models.py:43-55` | `supplier_number`は`unique=True`（DB制約）。`name`/`email`はDB制約としてはユニークではなく、シリアライザの`validate_name`/`validate_email`でのみ重複防止（`inventory.PurchaseOrder`等から`supplier_number`をto_field参照）。 |
| `Warehouse` | `models.py:59-68` | `id`はUUIDv7主キー。`warehouse_number`は`unique=True`。`layout_cols`/`layout_rows`はレイアウト機能用でデフォルト20。`WarehouseLocation`から`on_delete=CASCADE`で参照されるため削除するとロケーションも道連れで消える（`ProtectedError`にはならない）。 |
| `WarehouseLocation` | `models.py:72-94` | `(warehouse, code)`に`UniqueConstraint`。`code`は`inventory.Inventory.location`の文字列と一致させる運用（DBレベルでの整合性保証はない）。 |
| `Customer` | `models.py:98-105` | `code`は`unique=True`。 |
| `WorkCenter` | `models.py:109-116` | `code`は`unique=True`。 |
| `UnitCost` | `models.py:120-140` | `item`は`Item`へ`to_field="code"`のFK、`on_delete=PROTECT`。`(item)`に`UniqueConstraint`（1品目1単価）。 |
| `BillOfMaterial` | `models.py` | UUIDv7主キー。`product`（`Item`、製品・中間品限定）・`material`（`Item`、材料・中間品限定）はいずれも`to_field="code"`、`on_delete=PROTECT`のFK。中間品を親にも子にもできる多階層構成で、循環参照は登録時に拒否（`master/bom.py`）。`(product, material)`に`UniqueConstraint`。`quantity`は正数のみ許容（小数3桁）。 |

## 4. 既存自動テストの状況

`master/tests.py`は空（コメントのみ）だった。8モデル全てのCRUD・バリデーション・削除時の
`ProtectedError`ハンドリングについて自動テストが**存在しなかった**。本書はこのギャップを埋めることを
主目的とする（`BillOfMaterial`は2026-09-05のBOM機能追加時に`master/tests/test_bill_of_material.py`として
後から追加）。

## 5. テストケース一覧

### 5.1 品目 CRUD（`ItemViewSet`、`master/tests/test_item.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-ITEM-01 | 正常系 | `GET items/` | Itemが存在 | 一覧取得 | 200、`item_type`/`provision_type`は表示名（`get_..._display`） | list専用の`ItemSerializer` |
| MST-ITEM-02 | 正常系 | `POST items/` | - | 有効なデータで作成 | 201、DBに反映 | |
| MST-ITEM-03 | 異常系 | `POST items/` | `code`重複 | 作成 | 400（`code`にUniqueValidatorエラー） | |
| MST-ITEM-04 | 正常系 | `POST items/` | `name`重複 | 作成 | 201（品番名の重複は許可。外部システムの品名に合わせるため） | |
| MST-ITEM-05 | 境界値 | `PATCH items/{id}/` | 既存Itemが存在 | `code`を変更しようとする | 200だが`code`は変化しない | 更新時`read_only`化（`get_fields`）、他アプリからのFK整合性保護のため |
| MST-ITEM-06 | 正常系 | `PATCH items/{id}/` | 既存Itemが存在 | `name`を更新 | 200、DBに反映 | |
| MST-ITEM-07 | 正常系 | `DELETE items/{id}/` | 参照されていないItem | 削除 | 200、DBから削除 | |
| MST-ITEM-08 | 異常系 | `DELETE items/{id}/` | `UnitCost`から参照されている | 削除 | 400、`{"error": ...}`、DBに残存 | `ProtectedError`を`CustomSuccessMessageMixin.destroy`が捕捉 |
| MST-ITEM-09 | 異常系 | `GET items/` | 未認証 | 呼び出し | 401 | |
| MST-ITEM-TYPE-PLAN-01 | 異常系 | `PATCH items/{id}/` | 生産計画の製品・所要部品に使われている品目 | 製品→材料、材料→製品 | 400（材料→中間品のように使い方が変わらない変更は200） | 2026-11-27 追加。修正前はBOMの有無だけを確認していた |
| MST-ITEM-DEFLOC-01 | 正常系 | `PATCH items/{id}/`・`GET items/` | 主(WH-A/A-01)と追加2件(WH-A/A-02、WH-B/B-01)を登録 | 登録・一覧取得 | 200、`default_locations` に主→追加の順で3件返る | 2026-12-21 追加 |
| MST-ITEM-DEFLOC-02 | 正常系 | `PATCH items/{id}/` | 追加の入庫場所あり | `extra_default_locations` を送る／省略／空配列 | 送ると丸ごと置換、省略は変更なし、空配列で全削除 | |
| MST-ITEM-DEFLOC-03 | 異常系 | `PATCH items/{id}/` | 主と同じ場所／存在しない倉庫／空白だけの棚番 | 追加として送る | いずれも400 | |
| MST-ITEM-DEFLOC-04 | 正常系 | `POST items/` | 倉庫なし(null)の追加場所 | 作成 | 201、倉庫指定なしの場所として登録される | |

#### 権限（`base.permissions.IsAuthenticatedCreateAdminChange`、`master/tests/test_permissions.py`）

マスター（品目・サプライヤー・倉庫・棚・用途・顧客・ワークセンター・標準単価・BOM・稼働日カレンダー）と設備・検査項目マスターは、参照・新規登録は認証済みユーザー、既存データの変更・削除は管理者(スタッフ)のみ。CRUDの各ケースは管理者で確認する。

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-PERM-01 | 正常系 | `GET`/`POST items/` | 一般ユーザー | 一覧・新規登録 | 200 / 201 | 2026-11-27 追加 |
| MST-PERM-02 | 異常系 | `PATCH`/`DELETE items/{id}/` | 一般ユーザー | 変更・削除 | 403、変わらない | 2026-11-27 追加。画面でも一般ユーザーには編集・削除ボタンを出さない |

### 5.2 サプライヤー CRUD（`SupplierViewSet`、`master/tests/test_supplier.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-SUP-01 | 正常系 | `POST suppliers/` | - | 有効なデータで作成 | 201 | |
| MST-SUP-02 | 異常系 | `POST suppliers/` | `supplier_number`重複 | 作成 | 400（DB制約＋UniqueValidator） | |
| MST-SUP-03 | 異常系 | `POST suppliers/` | `name`重複 | 作成 | 400（`validate_name`によるアプリケーションレベルの重複チェック） | DB制約ではない |
| MST-SUP-04 | 異常系 | `POST suppliers/` | `email`重複 | 作成 | 400（`validate_email`） | |
| MST-SUP-05 | 境界値 | `POST suppliers/` | - | `email`を省略 | 201（`allow_blank`/`allow_null`） | |
| MST-SUP-06 | 境界値 | `PATCH suppliers/{id}/` | 既存Supplierが存在 | `supplier_number`を変更しようとする | 200だが変化しない | 更新時`read_only`化 |
| MST-SUP-07 | 正常系 | `PATCH suppliers/{id}/` | 既存Supplierが存在 | 自分自身の既存`email`と同じ値でPATCH | 200（自分自身は重複チェックから除外） | `validate_email`が`exclude(pk=self.instance.pk)`しているため |

### 5.3 倉庫 CRUD（`WarehouseViewSet`、`master/tests/test_warehouse.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-WH-01 | 正常系 | `POST warehouses/` | - | `layout_cols`/`layout_rows`を省略して作成 | 201、デフォルト値20/20が設定される | |
| MST-WH-02 | 異常系 | `POST warehouses/` | `warehouse_number`重複 | 作成 | 400 | |
| MST-WH-03 | 境界値 | `PATCH warehouses/{id}/` | 既存Warehouseが存在 | `warehouse_number`を変更しようとする | 200だが変化しない | 更新時`read_only`化 |
| MST-WH-04 | 正常系 | `PATCH warehouses/{id}/` | 既存Warehouseが存在 | `layout_cols`/`layout_rows`を更新 | 200、DBに反映 | 倉庫レイアウト機能用 |
| MST-WH-05 | 正常系 | `DELETE warehouses/{id}/` | 紐づく`WarehouseLocation`が存在 | 削除 | 200、`WarehouseLocation`も連鎖削除される | `on_delete=CASCADE`（`ProtectedError`にはならない） |

### 5.4 倉庫ロケーション CRUD（`WarehouseLocationViewSet`、`master/tests/test_warehouse_location.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-WHLOC-01 | 正常系 | `GET warehouse-locations/` | 複数倉庫にロケーションが存在 | 一覧取得 | 200、全件 | |
| MST-WHLOC-02 | 正常系 | `GET warehouse-locations/?warehouse=WH-A` | 複数倉庫にロケーションが存在 | 倉庫番号でフィルタ | 200、指定倉庫の分のみ | `get_queryset`によるカスタムフィルタ |
| MST-WHLOC-03 | 正常系 | `POST warehouse-locations/` | 対象倉庫が存在 | 有効なデータで作成 | 201、`warehouse`は`warehouse_number`のSlugRelatedFieldで解決 | |
| MST-WHLOC-04 | 異常系 | `POST warehouse-locations/` | 同一倉庫内に同じ`code`が既存 | 作成 | 400（`UniqueTogetherValidator`） | |
| MST-WHLOC-05 | 正常系 | `POST warehouse-locations/` | 別倉庫に同じ`code`が既存 | 作成 | 201（倉庫が異なれば同じ棚番でも許容） | |
| MST-WHLOC-06 | 異常系 | `POST warehouse-locations/` | - | 存在しない`warehouse_number`を指定 | 400（`SlugRelatedField`の解決失敗） | |
| MST-WHLOC-07 | 正常系 | `DELETE warehouse-locations/{id}/` | 既存ロケーションが存在 | 削除 | 200、DBから削除 | |

### 5.5 顧客 CRUD（`CustomerViewSet`、`master/tests/test_customer.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-CUST-01 | 正常系 | `POST customers/` | - | 有効なデータで作成 | 201 | |
| MST-CUST-02 | 異常系 | `POST customers/` | `code`重複 | 作成 | 400 | |
| MST-CUST-03 | 境界値 | `PATCH customers/{id}/` | 既存Customerが存在 | `code`を変更しようとする | 200だが変化しない | 更新時`read_only`化 |
| MST-CUST-04 | 正常系 | `DELETE customers/{id}/` | 既存Customerが存在 | 削除 | 200、DBから削除 | |

### 5.6 ワークセンター CRUD（`WorkCenterViewSet`、`master/tests/test_work_center.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-WC-01 | 正常系 | `POST work-centers/` | - | 有効なデータで作成 | 201 | |
| MST-WC-02 | 異常系 | `POST work-centers/` | `code`重複 | 作成 | 400 | |
| MST-WC-03 | 境界値 | `PATCH work-centers/{id}/` | 既存WorkCenterが存在 | `code`を変更しようとする | 200だが変化しない | 更新時`read_only`化 |
| MST-WC-04 | 正常系 | `DELETE work-centers/{id}/` | 既存WorkCenterが存在 | 削除 | 200、DBから削除 | |

### 5.7 標準単価 CRUD（`UnitCostViewSet`、`master/tests/test_unit_cost.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-UC-01 | 正常系 | `POST unit-costs/` | 対象Itemが存在 | 有効なデータで作成 | 201、`item`は`code`のSlugRelatedFieldで解決 | |
| MST-UC-02 | 異常系 | `POST unit-costs/` | 同一Itemに対する`UnitCost`が既存 | 作成 | 400（`UniqueValidator`、1品目1単価） | |
| MST-UC-03 | 異常系 | `POST unit-costs/` | - | 存在しない`item`コードを指定 | 400 | |
| MST-UC-04 | 正常系 | `PATCH unit-costs/{id}/` | 既存UnitCostが存在 | `cost`を更新 | 200、DBに反映 | |
| MST-UC-05 | 正常系 | `GET unit-costs/` | UnitCostが存在 | 一覧取得 | 200、`item`は品目コード文字列で表示 | |
| MST-UC-VAL-01 | 異常系 | `POST unit-costs/`・`POST warehouses/` | — | 標準単価 -1、倉庫のレイアウト列数 0 | 400 | 2026-11-27 追加（棚の幅・高さも1以上） |
| MST-UC-06 | 正常系 | `DELETE unit-costs/{id}/` | 既存UnitCostが存在 | 削除 | 200、DBから削除 | |

### 5.8 使用部品構成／BOM CRUD（`BillOfMaterialViewSet`、`master/tests/test_bill_of_material.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-BOM-01 | 正常系 | `POST bill-of-materials/` | 対象の`product`/`material`が存在 | 有効なデータで作成 | 201 | |
| MST-BOM-02 | 異常系 | `POST bill-of-materials/` | 同一`(product, material)`の組が既存 | 作成 | 400（`UniqueValidator`） | |
| MST-BOM-03 | 異常系 | `POST bill-of-materials/` | `product`に`item_type="material"`の品目を指定 | 作成 | 400 | |
| MST-BOM-04 | 異常系 | `POST bill-of-materials/` | `material`に`item_type="product"`の品目を指定 | 作成 | 400 | |
| MST-BOM-05 | 異常系 | `POST bill-of-materials/` | - | `quantity=0` | 400（正数のみ許容） | |
| MST-BOM-06 | 正常系 | `PATCH bill-of-materials/{id}/` | 既存BOM行が存在 | `quantity`を更新 | 200、DBに反映 | |
| MST-BOM-07 | 正常系 | `GET bill-of-materials/` | BOM行が存在 | 一覧取得 | 200、`product`/`material`は品目コード、`product_name`/`material_name`/`material_unit`も含む | |
| MST-BOM-08 | 正常系 | `DELETE bill-of-materials/{id}/` | 既存BOM行が存在 | 削除 | 200、DBから削除 | |
| MST-BOM-09 | 異常系 | `DELETE items/{id}/` | `BillOfMaterial`から`material`として参照されているItem | 削除 | 400、BOM行は残存 | `on_delete=PROTECT`（MST-ITEM-08と同様のパターン） |
| MST-BOM-10 | 正常系 | `GET bill-of-materials/?search_product=` / `?search_material=` | 複数のBOM行が存在 | コードまたは名称の一部で検索 | 200、該当行のみ。両方指定はAND | `page`なしは`{"data": [...]}` |
| MST-BOM-11 | 正常系 | `GET bill-of-materials/?page=` | BOM行が26件以上 | ページを指定して取得 | 200、`results`が25件ずつ、`count`/`total_pages`/`current_page`を返す | |
| MST-BOM-12 | 異常系 | `GET bill-of-materials/?page=` | - | 範囲外のページを指定 | 404 | |

### 5.8.1 多階層BOM（中間品・循環参照・展開、`master/tests/test_bill_of_material.py`）

前提: 製品A = 中間品S×2 + 材料X×1、中間品S = 材料X×3 + 材料Y×0.5。

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MST-BOMML-01 | 正常系 | `POST bill-of-materials/` | - | 中間品Tの部品に中間品Sを登録 | 201 | 中間品は親にも子にもなれる |
| MST-BOMML-02 | 異常系 | `POST bill-of-materials/` | - | 中間品Sの部品に中間品S自身 | 400(循環参照) | |
| MST-BOMML-03 | 異常系 | `POST bill-of-materials/` | T→S の構成あり | Sの部品にTを登録 | 400、登録されない | 間接的な循環 |
| MST-BOMML-04 | 異常系 | `PATCH bill-of-materials/{id}/` | T→S の構成あり | S→Y の行の部品をTに変更 | 400 | |
| MST-BOMML-05 | 正常系 | `GET bill-of-materials/explode/?product=A&quantity=10` | - | 展開 | 200、S=20(階層1)、その下のX=60・Y=10(階層2)、最下位の合計はX=70・Y=10(中間品は合計に含めない) | |
| MST-BOMML-06 | 異常系 | `GET bill-of-materials/explode/` | - | `product`未指定/存在しない品目 | 400/404 | |
| MST-BOMML-07 | 異常系 | `GET bill-of-materials/explode/` | - | `quantity`が数値以外/0 | 400 | |

### 5.9 在庫用途 CRUD（`StockPurposeViewSet`、`master/tests/test_stock_purpose.py`）

| ケースID | 分類 | 前提条件 | 入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|
| MST-SP-01 | 正常系 | - | 用途コード・名称で作成 | 201。有効フラグは既定で有効 | |
| MST-SP-02 | 異常系 | 同一コードが既存 | 同じ用途コードで作成 | 400 | |
| MST-SP-03 | 正常系 | - | 更新で用途コードを変更 | 200。コードは変更されず、名称のみ更新（コードは読み取り専用） | 在庫等から参照されているため |
| MST-SP-04 | 正常系 | 未使用の用途 | 削除 | 削除される | |
| MST-SP-05 | 異常系 | 在庫で使用中の用途 | 削除 | 400。用途は残る（無効にして運用） | |

## 6. シリアライザの read_only_fields 確認

| ケースID | 分類 | 対象 | 内容 |
|---|---|---|---|
| MST-ITEM-05（兼） | 正常系 | `ItemCreateUpdateSerializer` | `get_fields`により、更新時のみ`code`が`read_only`になる（他アプリからのFK整合性保護） |
| MST-SUP-06（兼） | 正常系 | `SupplierCreateUpdateSerializer` | `get_fields`により、更新時のみ`supplier_number`が`read_only`になる |
| MST-WH-03（兼） | 正常系 | `WarehouseCreateUpdateSerializer` | `get_fields`により、更新時のみ`warehouse_number`が`read_only`になる |
| MST-CUST-03（兼） | 正常系 | `CustomerCreateUpdateSerializer` | `get_fields`により、更新時のみ`code`が`read_only`になる |
| MST-WC-03（兼） | 正常系 | `WorkCenterCreateUpdateSerializer` | `get_fields`により、更新時のみ`code`が`read_only`になる |

## 7. 既知の懸念事項

コードレビューおよび自動テスト作成の過程で判明した実装上の懸念点。

1. **【修正済み・2026-07-23】`master/__init__.py`が欠落していた**:
   `inventory`/`production`/`users`アプリには存在する`__init__.py`が`master`アプリのみ欠落していた
   （`ls backend/src/master/`で直接確認）。Django自体のアプリロードはPython 3の名前空間パッケージ機構で
   動作してしまうため気付きにくいが、[03_production.md 既知の懸念事項](./03_production.md#7-既知の懸念事項)
   と同様、Djangoのテストランナー(`DiscoverRunner.find_top_level()`)がトップレベルパッケージの判定を誤り、
   相対importを使うテストモジュールの検出が壊れる原因になる。`touch backend/src/master/__init__.py`で修正。
2. **`master`アプリ自体には`@property`のORM誤用バグは見つからなかった**:
   `inventory`/`production`で複数回発見された「モデルの`@property`（`part_code`等）を`.filter()`/`.values()`に
   誤って渡してしまい`FieldError`になる」という不具合パターンについて確認したが、`master/models.py`には
   `@property`が一切定義されておらず（該当プロパティは参照元の`inventory`/`production`側に存在する）、
   `master/rest_views.py`・`master/serializers.py`内のクエリはいずれも実カラムのみを参照しており、
   該当する不具合は見つからなかった。
3. **`Warehouse`/`Item`等の削除時、`inventory`/`production`側の参照整合性は本アプリのテスト範囲外**:
   `UnitCost`（`master`アプリ内）は`on_delete=PROTECT`のため削除時に適切に400へ変換されることを確認済み
   （MST-ITEM-08）が、`inventory.Inventory`/`production.ProductionPlan`等、他アプリから`to_field`でこれらの
   マスタを参照しているモデルの`on_delete`設定次第では、`master`単体のテストでは再現できない削除時エラーが
   実運用で発生しうる。クロスアプリの整合性検証は今後の課題（[03_production.md 既知の懸念事項2](./03_production.md#7-既知の懸念事項)
   と同様、対応要否はユーザー側の運用方針次第）。
