# テスト仕様書: 生産管理 (production)

## 1. 対象範囲

`backend/src/production` アプリが提供するAPI（DRF `ModelViewSet`）を対象とする。

- 対象: 生産計画 (`ProductionPlan`)、生産計画の所要部品 (`ProductionPlanMaterial`)、使用部品 (`PartsUsed`、旧来の部品構成)、材料引当 (`MaterialAllocation`)、
  作業進捗 (`WorkProgress`) の各エンドポイントおよび付随するカスタムアクション（`production/rest_views.py`）と、
  それらが委譲するサービス層（`production/services/allocation.py`, `progress.py`, `queries.py`）。
  複数の生産計画を横断する部品供給シミュレーション (`PartsSupplySimulationView`, `GET parts-supply-simulation/`)
  および委譲先の`production/services/simulation.py`も対象に含む。
- **範囲外（他アプリの責務）**:
  - 在庫 (`inventory.Inventory`) 自体のCRUD・`move`/`adjust`/`allocate`/`issue` アクションは `inventory` アプリの範囲
    （[01_inventory.md](./01_inventory.md)参照）。本アプリのサービス層は `inventory.Inventory` を直接
    `select_for_update()` して `reserved`/`quantity` を更新するため、`inventory` 側のロック粒度・整合性への
    影響を本書 [7. 既知の懸念事項](#7-既知の懸念事項) に注記する。
  - 品目・倉庫等のマスタデータのCRUDは `master` アプリの範囲。
- 画面遷移用の非APIビュー（`production/views/`, `production/urls.py`）は対象外。

## 2. 前提・テスト環境

- 実行コマンド: `script/run_tests.sh production`
- テストクラスは `rest_framework.test.APITestCase` を使用し、`reverse("production_api:<url_name>")` でURL解決する。
- 認証: 全ViewSetが `permission_classes = [IsAuthenticated]`。2026-09-05以前は認証設定がコメントアウトされ
  実質`AllowAny`になっていたが、修正済み（[7. 既知の懸念事項](#7-既知の懸念事項)参照）。テストでは
  `force_authenticate`を使用する。
- 関連モデル（`master.Item`, `master.Warehouse`, `inventory.Inventory`, `inventory.SalesOrder`）のテストデータ作成が前提となる。
- 完成品の入庫倉庫・棚番は、完了報告(`update-progress`)の `warehouse`/`location` で指定する。省略時は製品の品番マスタの
  デフォルト入庫倉庫・棚番、デフォルト入庫倉庫も無ければ `settings.DEFAULT_FINISHED_GOODS_WAREHOUSE`（デフォルト `"FG-MAIN"`）。
  初回完了時に `ProductionPlan.finished_goods_warehouse`/`finished_goods_location` へ記録し、完了数量の増減・完了の取消は
  記録した倉庫に対して行う（記録の無い、変更前に完了した計画は `FG-MAIN`）。テストではこの倉庫番号で `Warehouse`/`Inventory` を用意する。

## 3. モデル仕様まとめ（テスト観点の根拠）

| モデル | 参照 | テスト上の要注意点 |
|---|---|---|
| `ProductionPlan` | `models.py` | `status` choices: `PENDING`/`IN_PROGRESS`/`COMPLETED`/`ON_HOLD`/`CANCELLED`。`product`はItem(製品・中間品)へのFK(`to_field="code"`)。`production_plan`(文字列)は旧来`PartsUsed`と紐付けていたBOM識別子で、現在は業務処理から参照しない。 |
| `ProductionPlanMaterial` | `models.py` | 計画ごとの所要部品。`(production_plan, material)`に一意制約。計画作成時にBOMマスターの直下の子品目がコピーされ(`signals.py`)、計画数量の変更で`required_quantity`(1個あたり×計画数量の切り上げ)を再計算、製品の変更でコピーし直す。 |
| `PartsUsed` | `models.py` | 旧来の部品構成(文字列のBOM識別子単位)。所要部品は`ProductionPlanMaterial`に移行済み(マイグレーション0010)で、業務処理からは参照しない。 |
| `MaterialAllocation` | `models.py` | `status` choices: `ALLOCATED`/`ISSUED`/`RETURNED`。`allocation_type`: `NORMAL`(所要量に対する引当)/`ADDITIONAL`(歩留まり・ロス等の追加出庫。即時ISSUED、所要量の消化に数えず、完了取消でも戻さない)。 |
| `WorkProgress` | `models.py:207-253` | `status` choices: `NOT_STARTED`/`IN_PROGRESS`/`COMPLETED`/`PAUSED`。`(production_plan, process_step)`に一意制約。`update_production_progress_service`は常に`process_step="Overall Plan Progress"`で`get_or_create`する。 |

## 4. 既存自動テストの状況

`production/tests.py` は空（コメントのみ）。カスタムアクション（`required-parts`/`allocate-materials`/
`update-progress`/`change-status`）、標準CRUD、サービス層のいずれについても自動テストが**存在しない**。
本書はこのギャップを埋めることを主目的とする。

## 5. テストケース一覧

### 5.1 生産計画 CRUD・検索（`ProductionPlanViewSet` 標準機能）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-CRUD-01 | 正常系 | `GET plans/` | 複数件のProductionPlanが存在 | 一覧取得 | 200、`results`に全件含まれる | |
| PP-CRUD-02 | 正常系 | `POST plans/` | Item(`item_type="product"`)が存在 | 有効なデータで作成 | 201、DBにレコード作成 | |
| PP-CRUD-03 | 異常系 | `POST plans/` | - | `planned_start_datetime >= planned_end_datetime` | 400（シリアライザ`validate`） | |
| PP-CRUD-04 | 正常系 | `PATCH plans/{id}/` | 既存のPlanが存在 | `remarks`のみ更新 | 200、他フィールドは不変 | |
| PP-CRUD-05 | 異常系 | `PATCH plans/{id}/` | 既存のPlanが存在 | `planned_start_datetime`のみ更新して既存`planned_end_datetime`以降にする | 400（instanceの既存値とのクロスバリデーション） | |
| PP-CRUD-06 | 正常系 | `GET plans/?plan_name=...` | 複数件存在 | 部分一致検索 | 200、一致する件のみ | `icontains` |
| PP-CRUD-07 | 正常系 | `GET plans/?status__in=PENDING,COMPLETED` | 複数ステータスのPlanが存在 | 複数値OR検索 | 200、該当ステータスのみ | `CharInFilter` |
| PP-CRUD-08 | 正常系 | `GET plans/?ordering=product_code` | 複数Planが存在 | `product_code`でソート指定 | 200、`product`へ変換されエラーにならない | 2026-07-22 `query_params`直接代入によるAttributeErrorを修正済み（[7. 既知の懸念事項](#7-既知の懸念事項)参照） |
| PP-CRUD-09 | 正常系 | `GET plans/?planned_start_datetime_after=...&planned_start_datetime_before=...` | 複数Planが存在 | 期間検索 | 200、範囲内のみ | |

### 5.2 必要部品リスト取得 `required-parts`（`GET plans/{id}/required-parts/`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-REQ-01 | 正常系 | `required-parts` | 計画に所要部品(`ProductionPlanMaterial`)が登録済み | GET | 200、`part_code`/`quantity_per_unit`/`required_quantity`/`inventory_quantity`/`already_allocated_quantity`/`additional_issued_quantity`/`warehouses`を含む配列 | |
| PP-REQ-02 | 境界値 | `required-parts` | 計画に所要部品が1件もない | GET | 200、空配列 | |
| PP-REQ-03 | 正常系 | `required-parts` | 部品の在庫が複数倉庫にあり、一方は全量引当済み | GET | `warehouses`は引当可能数の多い順で、引当可能数0の倉庫は含まない | 倉庫は引当時に選ぶ |
| PP-REQ-04 | 正常系 | `required-parts` | 部品の在庫が複数倉庫にある | GET | `inventory_quantity`は全倉庫の引当可能数の合計 | |
| PP-REQ-05 | 正常系 | `required-parts` | 通常引当・返却済み引当・追加出庫が混在 | GET | `already_allocated_quantity`は通常引当(返却済みを除く)のみ、`additional_issued_quantity`は追加出庫分 | |
| PP-REQ-06 | 境界値 | `required-parts` | 該当`Inventory`が`is_active=False`または`is_allocatable=False` | GET | `inventory_quantity`に含まれない | |

### 5.3 資材引当 `allocate-materials`（`POST plans/{id}/allocate-materials/`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-ALLOC-01 | 正常系 | `allocate-materials` | 十分な在庫が存在 | 1件の引当リクエスト | 200、`Inventory.reserved`加算、`MaterialAllocation`(status=ALLOCATED)作成、内部`SalesOrder`(`INT-`prefix)作成 | 2026-07-22 `material_code`プロパティ誤用によるFieldErrorを修正済み（[7. 既知の懸念事項](#7-既知の懸念事項)参照） |
| PP-ALLOC-02 | 正常系 | `allocate-materials` | 計画の所要部品が登録済みで、所要数量以内 | 引当リクエスト | 200 | |
| PP-ALLOC-03 | 異常系 | `allocate-materials` | 既存引当+今回要求が所要数量を超過(同一リクエスト内の重複行を含む。返却済みは数えない: 03b/03c) | 引当リクエスト | 400、`Inventory.reserved`は変更されない（トランザクションロールバック） | |
| PP-ALLOC-03d | 異常系 | `allocate-materials` | 計画の所要部品に含まれない部品 | 引当リクエスト | 400(所要量を超える分・構成外の部品は追加出庫または構成の編集で扱う) | |
| PP-ALLOC-04 | 異常系 | `allocate-materials` | 対象`Inventory`が存在しない | 引当リクエスト | 400 | |
| PP-ALLOC-05 | 異常系 | `allocate-materials` | `Inventory.is_active=False`または`is_allocatable=False` | 引当リクエスト | 400 | |
| PP-ALLOC-06 | 異常系 | `allocate-materials` | `available_quantity`が要求数量未満 | 引当リクエスト | 400 | |
| PP-ALLOC-07 | 異常系 | `allocate-materials` | 複数件のリクエストのうち1件が失敗 | `allocations`に2件、片方のみ在庫不足 | 400、成功したはずの1件目分も含めて`reserved`は元に戻る（`transaction.atomic`） | |
| PP-ALLOC-08 | 異常系 | `allocate-materials` | - | `allocations`が空リスト/リスト以外 | 400 | |
| PP-ALLOC-09 | 境界値 | `allocate-materials` | - | `quantity_to_allocate=0`または負数 | 0はスキップ（エラーにならず何も処理されない）、負数はエラーメッセージに追加され400 | サービス内で`<=0`はcontinue、`<0`のみエラー追加という非対称な扱い（[7. 既知の懸念事項](#7-既知の懸念事項)参照） |

### 5.4 進捗更新 `update-progress`（`POST plans/{id}/update-progress/`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-PROG-01 | 正常系 | `update-progress` | Plan.status=PENDING | `status=IN_PROGRESS` | 200、`plan.actual_start_datetime`設定、`WorkProgress`(process_step="Overall Plan Progress")作成、status=IN_PROGRESS | |
| PP-PROG-02 | 正常系 | `update-progress` | Plan.status=IN_PROGRESS、完成品`Inventory`未作成 | `status=COMPLETED, good_quantity=10` | 200、完成品`Inventory`が`get_or_create`され`quantity+=10`、`StockMovement`(PRODUCTION_OUTPUT)作成、`WorkProgress.quantity_completed=10` | |
| PP-PROG-03 | 異常系 | `update-progress` | Plan.status=IN_PROGRESS | `status=COMPLETED`（`good_quantity`省略） | 400 | |
| PP-PROG-04 | 異常系 | `update-progress` | - | `good_quantity + defective_quantity > actual_quantity` | 400 | |
| PP-PROG-05 | 正常系 | `update-progress` | Plan.status=IN_PROGRESS、`MaterialAllocation`(ALLOCATED)が存在 | `status=COMPLETED` | 200、対象`MaterialAllocation`がISSUEDに変化、`Inventory.quantity`/`reserved`減算、`StockMovement`(used)作成、内部`SalesOrder`がshipped | 初回完了時のみ実行 |
| PP-PROG-06 | 正常系 | `update-progress` | Plan.status=COMPLETED（完了済み、quantity_completed=10） | 再度`status=COMPLETED, good_quantity=15`（差分再報告） | 200、完成品`Inventory.quantity`は差分(+5)のみ加算、資材は再消費されない（既にISSUED） | `adjustment = new - previous`ロジック |
| PP-PROG-07 | 正常系 | `update-progress` | Plan.status=COMPLETED（quantity_completed=10、資材消費済み） | `status=ON_HOLD` | 200、完成品在庫が10分減算(逆仕訳、`PRODUCTION_REVERSAL`)、消費済み材料が`ALLOCATED`に復元(`quantity`/`reserved`加算、内部SO=pending)、`WorkProgress`各種フィールドが0/Noneにリセット | COMPLETED離脱時の逆仕訳 |
| PP-PROG-08 | 異常系 | `update-progress` | Plan.status=COMPLETED、逆仕訳に必要な完成品在庫が既に減少・不足 | `status=ON_HOLD` | 400（`_reverse_inventory`が`ValueError`） | |
| PP-PROG-09 | 正常系 | `update-progress` | Plan.status=IN_PROGRESS | `status=CANCELLED` | 200、`plan.actual_end_datetime`設定、`WorkProgress.status=PAUSED` | |
| PP-PROG-10 | 異常系 | `update-progress` | - | `status`未指定 | 400 | |
| PP-PROG-11 | 正常系 | `update-progress` | Plan.status=ON_HOLD | `status=PENDING` | 200、`WorkProgress.status=NOT_STARTED` | |
| PP-PROG-14 | 正常系 | `update-progress` | 製品の品番マスタにデフォルト入庫倉庫 `WH-A`・棚番 `A-09` | `status=COMPLETED, good_quantity=10`（倉庫・棚番省略） | 200、`WH-A`/`A-09` に完成品10、計画に `finished_goods_warehouse=WH-A` を記録 | 2026-11-27 追加 |
| PP-PROG-15 | 正常系 | `update-progress` | PP-PROG-14 で完了後、品番マスタを `FG-MAIN`/`FG-09` に変更 | `good_quantity=15` に変更 → `status=ON_HOLD` | 増分は記録した `WH-A`/`A-09` に計上、取消も `WH-A` から減算。取消で記録をクリア | 同上 |
| PP-PROG-16 | 正常系 | `update-progress` | 品番マスタのデフォルト入庫倉庫なし・棚番 `X-01` | `status=COMPLETED`（倉庫・棚番省略） | `FG-MAIN`/`X-01` に計上 | 同上 |
| PP-PROG-17 | 正常系 | `update-progress` | 品番マスタのデフォルト入庫倉庫 `WH-A` | 良品0で完了 → 品番マスタを変更 → `good_quantity=3` | 良品0でも計上倉庫を記録し、増分は `WH-A` に計上 | 同上 |
| PP-PROG-18 | 異常系 | 品番マスタ | — | デフォルト入庫倉庫に存在しない倉庫を保存 | `IntegrityError`（倉庫マスターへの外部キー） | 2026-11-28 変更（REF-11）。以前は文字列のため保存でき、完了時に400にしていた |
| PP-PROG-19 | 正常系 | `update-progress` | 品番マスタのデフォルト `WH-A`/`A-09` | `status=COMPLETED, warehouse=FG-MAIN, location=FG-05` | 指定した `FG-MAIN`/`FG-05` に計上し記録（品番マスタより優先） | 同上 |
| PP-PROG-20 | 正常系 | `update-progress` | 品番マスタのデフォルト `WH-A`/`A-09` | `warehouse=FG-MAIN`（棚番省略） | 別倉庫のデフォルト棚番は使わず、`FG-MAIN` の棚番なしに計上 | 同上 |
| PP-PROG-21 | 異常系 | `update-progress` | `WH-A` で完了済み | 完了数量の変更時に `warehouse=FG-MAIN` を指定 | 400、在庫は変わらない（同じ `WH-A` の指定は200） | 同上 |
| PP-PROG-22 | 正常系 | `GET plans/{id}/` | 品番マスタのデフォルト `WH-A`/`A-09` | 未完了・完了済み・記録の無い完了済みの計画を取得 | `finished_goods_warehouse`/`finished_goods_location` が、未完了は初期値(`WH-A`/`A-09`)、完了済みは計上先、記録なしは `FG-MAIN` | 同上 |
| PP-PROG-23 | 正常系 | `update-progress` | `WH-A`/`A-01` に古い完成品在庫4、`WH-A`/`A-02` を指定して6で完了 | `status=ON_HOLD` | 計上した `A-02` から6を減らし、`A-01` の4は残る | 2026-11-27 追加 |
| PP-PROG-CONSUME-01 | 異常系 | `update-progress` | 進行中、引当した材料の在庫が無効 | `status=COMPLETED` | 400、計画は進行中のまま（材料を消費せずに完了にしない） | 2026-11-27 追加。修正前はログを出すだけで材料を消費せず完了していた |
| PP-PROG-DEST-01 | 異常系 | `update-progress` | `WH-A`/`A-05` で完了済み | 棚番 `A-06` を指定して完了数量を変更 | 400（同じ棚番・棚番の指定なしなら変更でき、`A-05` へ計上する） | 2026-11-27 追加。修正前は倉庫だけ確認し、棚番の変更は黙って無視していた |

### 5.5 使用部品 CRUD（`PartsUsedViewSet`）

旧来の部品構成。所要部品は`ProductionPlanMaterial`に移行済みで、画面からは削除した(APIのみ残存)。

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PU-CRUD-01 | 正常系 | `GET parts-used/` | 複数件存在 | 一覧取得 | 200、`-used_datetime`降順 | |
| PU-CRUD-02 | 正常系 | `GET parts-used/?production_plan=...` | 複数のBOM識別子が混在 | 部分一致検索 | 200、一致する件のみ | |
| PU-CRUD-03 | 正常系 | `GET parts-used/?part_code=...` | 複数部品が混在 | 部分一致検索 | 200、一致する件のみ | |
| PU-CRUD-04 | 異常系 | `POST parts-used/` | - | 作成 | 405（旧来の使用部品は参照専用。所要部品は `ProductionPlanMaterial` で扱う） | 2026-11-27 変更（REF-10） |

### 5.6 材料引当 CRUD・削除・ステータス変更（`MaterialAllocationViewSet`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| MA-CRUD-01 | 正常系 | `GET material-allocations/` | 複数件存在 | 一覧取得 | 200 | |
| MA-CRUD-02 | 正常系 | `GET material-allocations/?production_plan_id=...` | 複数Planの引当が混在 | フィルタ | 200、一致する件のみ | |
| MA-CRUD-03 | 正常系 | `PATCH material-allocations/{id}/` | 既存の引当が存在 | `status`を直接書き換え | `status`は`read_only_fields`のため無視され変化しない（200だがstatus不変） | change-status経由でのみ変更可能という設計 |
| MA-DEL-01 | 正常系 | `DELETE material-allocations/{id}/` | status=ALLOCATED | 削除 | 204、`Inventory.reserved`が引当数量分解放、内部`SalesOrder`がcanceled、レコード削除 | |
| MA-DEL-02 | 異常系 | `DELETE material-allocations/{id}/` | status=ISSUED | 削除 | 400、レコードは削除されない | |
| MA-DEL-03 | 異常系 | `DELETE material-allocations/{id}/` | status=RETURNED | 削除 | 400 | |
| MA-STATUS-01 | 正常系 | `change-status` | status=ALLOCATED、在庫十分 | `status=ISSUED` | 200、`Inventory.quantity`/`reserved`減算、`StockMovement`(used)作成、内部SO=shipped | |
| MA-STATUS-02 | 異常系 | `change-status` | status=ALLOCATED、`Inventory.quantity`が引当数量未満 | `status=ISSUED` | 400 | 在庫数量 < 引当済数量 はDB制約で作れないため、`Inventory.quantity`・`reserved` をともに引当数量未満(2)にして不整合を作る |
| MA-STATUS-03 | 正常系 | `change-status` | status=ISSUED | `status=RETURNED` | 200、`Inventory.quantity`加算(`reserved`は変化しない)、`StockMovement`(incoming)作成、内部SO=canceled | 引当解除済みのためreservedは戻さない仕様 |
| MA-STATUS-04 | 異常系 | `change-status` | status=ALLOCATED | `status=RETURNED`（許可されない遷移） | 400 | |
| MA-STATUS-05 | 異常系 | `change-status` | - | `status`未指定 | 400 | |
| MA-STATUS-06 | 異常系 | `change-status` | `allocation.warehouse`が未設定 | `status=ISSUED` | 400 | |
| PP-DELGUARD-01 | 異常系 | `DELETE plans/{id}/` | 引当済(ALLOCATED)の部品がある | 削除 | 400、計画は残る | |
| PP-DELGUARD-02 | 正常系 | `DELETE plans/{id}/` | 引当なし | 削除 | 204 | |
| PP-DELGUARD-03 | 異常系 | `DELETE plans/{id}/` | 完了・進行中の計画 | 削除 | 400、計画は残る | 2026-11-27 追加 |
| PP-DELGUARD-04 | 異常系 | `DELETE plans/{id}/` | ピッキング済(ISSUED)の部品がある | 削除 | 400、計画は残る | 2026-11-27 追加。修正前は出庫記録ごと消え、統合計画なら元計画で二重にピッキングできた |
| PP-DELGUARD-05 | 正常系 | `DELETE plans/{id}/` | 未着手の子計画がある | 親を削除 | 子計画は中止される | 2026-11-27 追加。修正前は親を失った子計画が未着手のまま残っていた |
| PP-DELGUARD-06 | 正常系 | `DELETE plans/{id}/` | 統合計画 | 削除 | 元計画は未着手に戻り、統合先が外れる | 2026-11-27 追加 |
| PP-CANCEL-01 | 正常系 | `update-progress` | 引当済(ALLOCATED)の部品がある通常の計画 | 中止 | 引当は解除され `Inventory.reserved` が戻り、内部SOはキャンセル | 2026-11-27 追加。修正前は引当が中止した計画に残り続けていた |
| PP-CANCEL-02 | 正常系 | 計画の中止 | 引当のある未着手の子計画 | 親を中止 | 子計画は中止され、子計画の引当も解除される | 2026-11-27 追加 |

### 5.7 作業進捗 CRUD（`WorkProgressViewSet`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| WP-CRUD-01 | 正常系 | `GET work-progress/` | 複数件存在 | 一覧取得 | 200 | |
| WP-CRUD-02 | 正常系 | `GET work-progress/?production_plan_id=...` | 複数Planの進捗が混在 | フィルタ | 200、一致する件のみ | |
| WP-CRUD-03 | 正常系 | `GET work-progress/?operator_id=...` | 複数作業者の進捗が混在 | フィルタ | 200、一致する件のみ | |
| WP-CRUD-04 | 異常系 | `POST work-progress/` | 同一`(production_plan, process_step)`が既存 | 重複作成 | 400（`IntegrityError`起因、DRFの一意制約バリデーション） | |
| WP-CRUD-05 | 異常系 | `POST work-progress/` | - | `start_datetime >= end_datetime` | 400（シリアライザ`validate`） | |
| WP-CRUD-06 | 正常系 | `PATCH work-progress/{id}/` | 既存レコードが存在 | `status`/`quantity_completed`を直接書き換え | `read_only_fields`のため無視され変化しない | `update-progress`経由でのみ変更可能という設計 |
| WP-OVERALL-01 | 異常系 | `DELETE work-progress/{id}/` | 完了済み計画の全体進捗("Overall Plan Progress") | 削除 | 400、行は残る | 2026-11-27 追加。修正前は削除後の再完了で完成品が二重計上され、完了の取消で完成品を減らせなかった |
| WP-OVERALL-02 | 異常系 | `PATCH work-progress/{id}/` | 全体進捗 | `process_step` を変更 | 400（備考の変更は 200。開始と終了が同時刻でも検証エラーにしない） | 2026-11-27 追加 |
| WP-OVERALL-03 | 異常系 | `POST work-progress/` | — | `process_step="Overall Plan Progress"` で作成 | 400（全体進捗は進捗更新だけが作る） | 2026-11-27 追加 |
| WP-OVERALL-04 | 正常系 | `DELETE work-progress/{id}/` | 全体進捗以外の工程 | 削除 | 204 | 2026-11-27 追加 |

### 5.8 部品供給シミュレーション（`PartsSupplySimulationView`、`production/tests/test_parts_supply_simulation.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PSS-01 | 正常系 | `GET parts-supply-simulation/` | 単独計画で必要数量が在庫内に収まる | `plan_ids=<id>` | 200、当該計画の`feasible=True`、`shortage_quantity=0` | |
| PSS-02 | 異常系 | `GET parts-supply-simulation/` | 共通部品を必要とする2計画があり、在庫が両方を賄えない | `plan_ids=<id1>,<id2>` | 200、開始日時が後の計画が`feasible=False`、`limiting_parts`に不足部品・不足数量、`parts`側にも`shortage_quantity`/`shortage_plan_id`が記録される | 開始日時が早い計画が優先的に充足される |
| PSS-03 | 正常系 | `GET parts-supply-simulation/` | 対象部品に`MaterialAllocation`（引当済み）が既に存在 | `plan_ids=<id>` | 200、`feasible=True`（引当済み分は`Inventory.reserved`側で加味され、不足として扱われない） | |
| PSS-04 | 正常系 | `GET parts-supply-simulation/` | 不足部品の`Item.lead_time_days`に7を設定し、計画開始日時を現在時刻とする | `plan_ids=<id>` | 200、`parts`側の`lead_time_days=7`、`order_by_date`=`shortage_date - 7日`、期限が既に過去のため`order_overdue=True` | 不足発生日からリードタイム分を遡った「発注要否期限」を算出する |
| PSS-05 | 正常系 | `GET parts-supply-simulation/` | `lead_time_days`未設定（デフォルト0）の部品が、計画開始日時30日後の計画で不足 | `plan_ids=<id>` | 200、`lead_time_days=0`、`order_by_date`が`shortage_date`と一致、`order_overdue=False` | リードタイム0日の場合は不足発生日＝発注要否期限になる |

| PSS-06 | 正常系 | `GET parts-supply-simulation/` | 共通部品の在庫が2倉庫に分かれ(合計8)、2計画がそれぞれ5必要 | `plan_ids=<id1>,<id2>` | 200、所要部品は倉庫を持たないため全倉庫合算で判定し、後の計画が不足2で`feasible=False` | |
| PSS-07 | 正常系 | `GET parts-supply-simulation/` | 所要5に対し追加出庫5のみ、在庫3 | `plan_ids=<id>` | 200、追加出庫は所要量の消化に数えないため不足2 | |
| PSS-08 | 正常系 | `GET parts-supply-simulation/` | 中間品の在庫0、開始前日に終わる中間品の生産計画(20、対象外) | 中間品20を使う計画のみ指定 | 200、`feasible=True`、`incoming_quantity=20`、`incoming_plans`に生産計画 | 対象に選ばない生産予定も数える |
| PSS-09 | 異常系 | `GET parts-supply-simulation/` | 開始後に終わる生産計画、保留中の生産計画 | 同上 | 200、どちらも数えず不足20 | |
| PSS-10 | 正常系 | `GET parts-supply-simulation/` | 在庫0、計画A(5)→生産予定10入荷→計画B(5) | A・Bを指定 | Aは不足、Bは生産可能、部品の不足数量5 | 入荷分はまず不足の穴埋めに充てる |
| PSS-11 | 正常系 | `GET parts-supply-simulation/` | 入荷見込みの生産計画自身が材料不足 | 両計画を指定 | 使う側は生産可能だが`incoming_plans[].at_risk=True` | |
| PSS-12 | 正常系/異常系 | `GET parts-supply-simulation/` | 用途A(4)・用途B(100)・汎用(10)の在庫、用途Aの計画 | 所要14／15 | 14は生産可能、15は不足1（用途Bの在庫は使わない）。`available_quantity`は使える在庫（14）のみ | `production/tests/test_parts_supply_simulation.py` |
| PSS-13 | 正常系 | `GET parts-supply-simulation/` | 用途A(4)・汎用(5)の在庫、用途Aの計画(所要6)→用途なしの計画(所要5) | 両計画を指定 | 用途Aの計画は用途A4+汎用2を使い、後の計画は汎用の残り3で不足2 | 用途の在庫を先に使う |
| PSS-14 | 異常系 | `GET parts-supply-simulation/` | 用途Aの在庫(10)のみ、用途なしの計画(所要5) | 計画を指定 | 不足5（用途なしの計画は汎用のみ使える） | |
| PSS-15 | 正常系 | 部品の利用可能数 | 用途B の計画は対象部品を使わない | 実行 | 部品の利用可能数に用途B の在庫を含めない（部品を使う計画の用途＋汎用のみ） | 2026-11-27 追加 |
| PSS-16 | 正常系 | 統合計画 | 統合計画と統合元の計画 | ステータス指定・計画ID指定で実行 | 統合元の計画は常に対象外で、所要量を二重に数えない | 2026-11-27 追加 |
| PSS-17 | 正常系 | 計画ごとの不足数 | 先行計画でも不足 | 実行 | `limiting_parts.shortage_quantity` は計画単体の不足数（部品の不足合計は累計） | 2026-11-27 追加。修正前は累計を返し過大表示になっていた |

### 5.9 生産計画の所要部品（`ProductionPlanMaterialViewSet`・`signals.py`、`production/tests/test_plan_materials.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-MAT-SNAP-01 | 正常系 | 計画作成 | 製品に材料(1.5)・中間品(2)、中間品に材料のBOMあり | 計画数量3で作成 | 所要部品は直下の2件のみ、材料は1.5×3=4.5→切り上げ5、中間品6 | 2階層目は含めない |
| PP-MAT-SNAP-02 | 正常系 | 計画更新 | 同上 | 計画数量を10に変更 | 所要数量を再計算(15) | |
| PP-MAT-SNAP-03 | 正常系 | 計画更新 | 計画の構成を編集済み | 計画名のみ変更 | 編集内容は保持される | |
| PP-MAT-SNAP-04 | 正常系 | 計画更新 | - | 製品を変更 | 新しい製品のBOMでコピーし直す | |
| PP-MAT-SNAP-05 | 正常系 | `POST plans/` | 中間品のBOMあり | 中間品を製品として計画作成 | 201、所要部品は中間品のBOMから作られる | |
| PP-MAT-SNAP-06 | 異常系 | `PATCH plans/{id}/` | 通常引当あり | 製品を変更 | 400(`errors.product_code`) | |
| PP-MAT-SNAP-07 | 正常系 | `PATCH plans/{id}/` | 通常引当あり | 同じ製品コードと計画名を送信 | 200 | |
| PP-MAT-01 | 正常系 | `GET plan-materials/?production_plan_id=` | 複数計画に所要部品あり | 一覧取得 | 対象計画の分のみ、部品名を含む | |
| PP-MAT-02 | 正常系 | `POST plan-materials/` | - | 1個あたり0.25で追加(計画数量10) | 201、`required_quantity=3` | |
| PP-MAT-03 | 異常系 | `POST plan-materials/` | 同じ部品が登録済み | 追加 | 400(`errors.material_code`) | |
| PP-MAT-04 | 異常系 | `POST plan-materials/` | - | 製品(材料・中間品以外)を部品に指定 | 400 | |
| PP-MAT-04b | 異常系 | `POST plan-materials/` | 中間品の計画 | 中間品自身を部品に指定 | 400 | |
| PP-MAT-05 | 異常系/正常系 | `PATCH plan-materials/{id}/` | 8引当済み | 所要数量を5/8にする変更 | 5は400、8は200 | 引当済数量を下回れない |
| PP-MAT-06 | 異常系 | `DELETE plan-materials/{id}/` | 通常引当あり | 削除 | 400 | |
| PP-MAT-07 | 正常系 | `DELETE plan-materials/{id}/` | 返却済み引当のみ | 削除 | 204 | |
| PP-MAT-08 | 異常系 | `PATCH`/`DELETE plan-materials/{id}/` | 計画が完了済み | 変更・削除 | 400 | 完了・中止した計画の構成は固定 |
| PP-MAT-09 | 正常系 | `POST plans/{id}/reset-materials/` | BOMマスターが変わっている | 実行 | 200、BOMマスターの構成でコピーし直す | |
| PP-MAT-10 | 異常系 | `POST plans/{id}/reset-materials/` | 通常引当あり | 実行 | 400、構成は変わらない | |
| PP-MAT-MIG-01 | 正常系 | マイグレーション0010 | 同じBOM識別子を参照する2計画、同一部品のPartsUsedが2行 | 移行 | 各計画に合計数量(10)で1行作成、1個あたりは数量÷計画数量(小数3桁) | 部品未設定の行は無視 |
| PP-MAT-MIG-02 | 正常系 | マイグレーション0010 | 所要部品が既にある計画 | 移行 | 既存の構成を変えない | |

### 5.10 追加出庫（`POST plans/{id}/issue-additional-materials/`、`production/tests/test_additional_issue.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-ADDISSUE-01 | 正常系 | 追加出庫 | 在庫10のうち6が他で引当済み | 3を追加出庫 | 200、在庫7(引当6は不変)、`MaterialAllocation`(ADDITIONAL, ISSUED, 備考)と`StockMovement`(used)作成 | |
| PP-ADDISSUE-02 | 正常系 | 追加出庫後の引当 | 追加出庫済み | 所要数量10を全量引当 | 200 | 追加出庫は所要量の消化に数えない |
| PP-ADDISSUE-03 | 異常系 | 追加出庫 | 2件目が在庫不足 | 2件まとめて出庫 | 400、1件目もロールバック | |
| PP-ADDISSUE-04 | 異常系 | 追加出庫 | - | 所要部品に無い部品 | 400 | |
| PP-ADDISSUE-05 | 異常系 | 追加出庫 | - | 空・リスト以外・0・数値以外 | 400 | |
| PP-ADDISSUE-06 | 異常系 | 追加出庫 | 計画が中止 | 出庫 | 400 | |
| PP-ADDISSUE-09 | 異常系 | 追加出庫 | 計画が完了 | 出庫 | 400（完了を取り消してから行う） | 2026-11-27 追加 |
| PP-ADDISSUE-07 | 正常系 | 完了の取消 | 追加出庫後に完了 | 完了→進行中 | 追加出庫はISSUEDのまま、在庫も戻らない | |
| PP-ADDISSUE-08 | 正常系 | `change-status` | 追加出庫済み | RETURNED | 200、在庫に戻る | 使わなかった分の返却 |

### 5.11 中間品の子計画（`services/intermediates.py`、`production/tests/test_intermediate_plans.py`）

構成: 製品 ← 中間品×2・材料×1 / 中間品(リードタイム2日) ← 材料×3

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-INT-01 | 正常系 | 計画作成 | 中間品の在庫なし | 計画数量10で作成 | 中間品20の子計画(親の開始日時に終了、2日前に開始、所要部品は材料60)、手配方法は子計画 | |
| PP-INT-02 | 正常系 | 計画作成 | 中間品の在庫15 | 同上 | 子計画は不足分の5 | |
| PP-INT-03 | 正常系 | `GET plans/{id}/intermediate-requirements/` | 中間品の在庫30 | 計画作成 | 子計画なし、`DECISION_REQUIRED`、見込み30、`pending_intermediate_count=1` | |
| PP-INT-04 | 正常系 | `POST plans/{id}/arrange-intermediates/` | 同上 | STOCK | 200、`COVERED`、`pending_intermediate_count=0` | |
| PP-INT-05 | 正常系 | `POST plans/{id}/arrange-intermediates/` | 同上 | CHILD_PLAN(数量省略)→CHILD_PLAN(4) | 20の子計画を作成、数量を指定すれば追加で作れる | |
| PP-INT-06 | 異常系 | `POST plans/{id}/arrange-intermediates/` | 作成後に在庫が5に減った | STOCK | 400 | 見込みが足りない場合は在庫を選べない |
| PP-INT-07 | 正常系 | 計画作成 | 在庫30、先に始まる計画が20使う | 後の計画を作成 | 子計画は10 | 先の計画の未引当の所要数を差し引く |
| PP-INT-08 | 正常系 | 計画作成 | 開始前に終わる中間品の生産計画(20) | 計画作成 | 子計画なし、`DECISION_REQUIRED` | 他の生産予定も見込みに数える |
| PP-INT-09 | 正常系 | 計画作成 | 中間品が別の中間品を使う | 計画作成 | 孫計画が子計画の開始日時に終わるよう作られる | 多階層 |
| PP-INT-10 | 正常系 | `PATCH plans/{id}/` | 在庫30 | 計画数量を20に変更 | 不足分10の子計画を作成 | |
| PP-INT-11 | 正常系 | `POST plan-materials/` | 在庫のない中間品 | 部品構成に追加 | 子計画を作成 | |
| PP-INT-12 | 異常系 | `POST plans/{id}/arrange-intermediates/` | - | 空・部品構成に無い品目・不正な手配方法・数量0・数値以外、完了した計画 | 400、子計画は作られない | |
| PP-INT-13 | 正常系 | `PATCH plans/{id}/` | 中間品20の子計画あり | 計画数量を6に変更 | 子計画は12(所要部品は36)に減る | |
| PP-INT-14 | 正常系 | `PATCH plans/{id}/` | 在庫15、子計画5 | 計画数量を8→5に変更 | 子計画は1に減り、次に中止。手配方法は未決定に戻り `DECISION_REQUIRED` | |
| PP-INT-15 | 正常系 | 計画の中止 | 未着手の子計画(孫計画あり)と進行中の子計画 | 親を中止 | 未着手の子計画・孫計画は中止、進行中の子計画は残る | |
| PP-INT-16 | 正常系 | `DELETE plan-materials/{id}/` | 中間品の子計画あり | 部品構成から中間品を削除 | 子計画は中止 | |
| PP-INT-17 | 正常系 | 計画作成 | 先に始まる計画の所要20を子計画で賄う(子計画の終了は後の計画の開始より後)、在庫20 | 後の計画を作成 | 子計画なし、見込み20 | 他の計画の子計画はその計画専用とみなす |
| PP-INT-18 | 正常系 | 計画作成 | 先に始まる計画の所要20に対し子計画が25 | 後の計画を作成 | 見込み5、子計画は15 | 所要数を超える子計画の余りは見込みに数える |

### 5.11a 中間品の展開（小計画を作らない）（`services/materials.py`、`production/tests/test_intermediate_plans.py` の `ExpandIntermediatesTests`・`ChildPlanModeSettingTests`）

構成は5.11と同じ。管理画面の設定（`child_plan_mode`: `create`=小計画を作る（既定）／`expand`=作らない／`per_plan`=計画ごとに選択）に従い、計画の `expand_intermediates` が決まる。`ExpandIntermediatesTests` は設定を `per_plan` にして実行する。

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-EXP-01 | 正常系 | 計画作成 | `expand_intermediates=true` | 計画数量10で作成 | 子計画なし。所要部品は材料1が10、材料2が60（中間品の行はなし） | 中間品×2 × 材料3個/中間品を展開 |
| PP-EXP-02 | 正常系 | 計画作成 | 製品の直下にも材料2（1個） | 同上 | 材料2の所要は70（経路が違う同じ材料は合算） | |
| PP-EXP-03 | 正常系 | 計画作成 | 中間品にBOMなし | 同上 | 中間品が20の部品としてそのまま残る | 展開できない中間品 |
| PP-EXP-04 | 正常系 | `POST plans/{id}/allocate-materials/` | 材料2の在庫100 | 60を引当 | 200、在庫の引当数が60 | 完成品の計画で材料を引当 |
| PP-EXP-05 | 正常系 | `POST plans/{id}/update-progress/` | - | 進行中→完了（良品10） | 200、完成品の在庫10、子計画なし | 作業進捗も完成品の計画だけ |
| PP-EXP-06 | 異常系 | `POST plans/{id}/arrange-intermediates/` | 展開する計画 | CHILD_PLAN | 400、子計画は作られない | |
| PP-EXP-07 | 正常系 | `PATCH plans/{id}/` | 展開する計画 | 計画数量を20に変更 | 材料2の所要は120、子計画なし | |
| PP-EXP-08 | 正常系 | `PATCH plans/{id}/` | 子計画ありの計画 | `expand_intermediates=true`（子計画あり→400、子計画を中止後→200） | 所要部品が材料まで展開し直される | 切替は引当・子計画がないときだけ |
| PP-EXP-09 | 異常系 | `PATCH plans/{id}/` | 引当あり | `expand_intermediates=false` | 400 | |
| PP-EXP-10 | 正常系 | 計画作成 | 指定なし | 計画作成 | `expand_intermediates=false`、子計画を作る | 既存の動きは変わらない |
| PP-EXP-11 | 正常系 | 統合対象の検出 | 展開する計画A・Cと、しない計画B | `find_merge_groups` | A・BとA・Cは別グループ（A・Cだけが統合対象） | |
| PP-EXP-12 | 正常系 | 計画作成 | 設定=`create` | `expand_intermediates=true`で作成 | falseになり、子計画を作る | 設定が優先 |
| PP-EXP-13 | 正常系 | 計画作成 | 設定=`expand` | 指定なしで作成 | trueになり、子計画なし・材料に展開 | |
| PP-EXP-14 | 正常系 | 計画作成 | 設定=`per_plan` | 指定なしで作成 | falseで子計画を作る | |
| PP-EXP-15 | 異常系 | `PATCH plans/{id}/` | 設定=`expand` | `expand_intermediates=true` | 400 | 計画ごとに選べるのは`per_plan`のときだけ |
| PP-EXP-16 | 正常系 | 設定の変更 | 展開する既存計画 | 設定を`create`へ | 既存計画は変わらない | 新しい計画から適用 |
| PP-EXP-17 | 正常系 | `POST plans/{id}/reset-materials/` | 設定=`expand`、展開されずに残った未着手の計画 | 読み込み直し | 展開する構成になり、未着手の子計画は中止 | |
| PP-EXP-18 | 正常系 | `POST plans/{id}/reset-materials/` | 設定=`expand`、着手済みの子計画がある計画 | 読み込み直し | 展開せず、中間品のまま | |
| PP-EXP-SET-01 | 正常系 | `GET base/child-plan-mode/` | 未設定 | 取得 | `{"mode": "create"}` | |
| PP-EXP-SET-02 | 正常系/異常系 | `PUT base/child-plan-mode/` | 管理者 | expand / per_plan / create、不正値 | 200で反映、不正値は400 | |
| PP-EXP-SET-03 | 異常系 | `PUT base/child-plan-mode/` | 一般ユーザー | expand | 403、設定は変わらない | |

### 5.11b BOM変更の一括反映（`GET plans/bom-differences/`・`POST plans/bulk-reset-materials/`、`production/tests/test_bom_resync.py`）

| ケースID | 分類 | 前提条件 | 入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|
| PP-RESYNC-01 | 正常系 | BOMマスターを変更 | 差異の取得 | 変更の影響を受ける未着手の計画と差分だけを返す | |
| PP-RESYNC-02 | 正常系 | 差異のある計画が2件 | 1件を選んで読み込み直し | 選んだ計画だけ更新 | |
| PP-RESYNC-03 | 異常系 | 進行中の計画 | 読み込み直し | 一覧に出ず、指定しても変更しない | 対象は未着手のみ |
| PP-RESYNC-04 | 異常系 | 引当あり | 読み込み直し | 対象外の理由を返し、変更しない | |
| PP-RESYNC-05 | 正常系 | 親子の計画 | 両方を選んで読み込み直し | 親から処理し、中止された子計画は変更しない | |
| PP-RESYNC-06 | 正常系 | 中間品を「在庫を使う」に決定済み | 読み込み直し | 手配方法を引き継ぐ | 個別の読み込み直しは未決定に戻る |
| PP-RESYNC-07 | 正常系 | 展開する計画、下位のBOMを変更 | 読み込み直し | 材料まで反映し、差異がなくなる | 小数3桁へ丸めて比較 |
| PP-RESYNC-08 | 異常系 | 一般ユーザー | 取得・読み込み直し | 403、変更しない | |
| PP-RESYNC-09 | 異常系 | 製品のBOMが未登録で、部品を手で登録した計画 | 読み込み直し | 対象外の理由を返し、部品構成を消さない | |

### 5.12 生産計画の用途（`ProductionPlan.purpose`、`production/tests/test_purpose_priority.py`）

| ケースID | 分類 | 前提条件 | 入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|
| PP-PUR-01 | 正常系 | 用途A(4)・用途B(100)・汎用(10)の在庫、用途Aの計画 | 材料を8引当 | 用途Aから4、汎用から4を引当。用途Bは引当しない。材料引当に用途Aを記録 | |
| PP-PUR-02 | 異常系 | 同上 | 使える在庫(14)を超える15を引当 | 400。用途Bの在庫は使わない | |
| PP-PUR-03 | 正常系/異常系 | 用途なしの計画 | 11／10を引当 | 11は400、10は汎用のみから引当 | |
| PP-PUR-04 | 正常系 | 引当済みの用途Aの計画 | 生産完了 | 引当時と同じ行（用途Aと汎用）の在庫と引当が消費される | |
| PP-PUR-05 | 正常系 | 引当済み | 材料引当を削除 | 引当時と同じ行の引当が解放される | |
| PP-PUR-06 | 異常系 | 材料の引当がある計画 | 計画の用途を変更 | 400 | |
| PP-PUR-07 | 正常系 | 用途Aの計画 | 所要部品の取得 | 在庫数は使える在庫（用途A+汎用）のみ集計 | |

### 5.13 出庫先ライン（`ProductionPlan.line` / `MaterialAllocation.line`、`production/tests/test_line.py`）

| ケースID | 分類 | 前提条件 | 入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|
| PP-LINE-01 | 正常系 | ラインLINE-1の計画 | ラインを指定せず引当 | 引当と内部出庫予定のラインがLINE-1になる | 計画のラインは既定値 |
| PP-LINE-02 | 正常系 | LINE-1の計画 | 引当時にLINE-2を指定 | 引当のラインがLINE-2になる | |
| PP-LINE-03 | 異常系 | 計画 | 存在しないラインで引当 | 400。引当は作成されない | |
| PP-LINE-04 | 正常系/異常系 | 引当済みの引当 | ラインをPATCHで変更→ピッキング→再度変更 | 引当済の間は変更でき内部出庫予定にも反映。出庫の在庫移動に出庫時点のラインを記録。ピッキング後の変更は400 | |
| PP-LINE-05 | 正常系 | LINE-1の引当 | `?line=LINE-1`／`LINE-2`／`none` で一覧取得 | 1件／0件／0件 | |

### 5.14 一覧での引当状況とまとめ引当（`GET plans/allocation-overview/`・`POST plans/bulk-allocate-materials/`、`production/tests/test_bulk_allocation.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-BULK-01 | 正常系 | `allocation-overview` | 製品にBOMなし | 計画IDを指定 | state=NO_MASTER | |
| PP-BULK-02 | 正常系 | `allocation-overview` | 在庫あり→在庫のない部品を追加 | 計画IDを指定 | READY、その後SHORTAGE(不足部品のコードを返す) | |
| PP-BULK-03 | 正常系 | `bulk-allocate-materials` | 1倉庫では足りず2倉庫の合計で足りる | 計画IDを指定 | 200、倉庫をまたいで所要数を引当、state=ALLOCATED | |
| PP-BULK-04 | 正常系 | `bulk-allocate-materials` | 在庫が所要に満たない | 計画IDを指定 | status=partial、引当可能な数量だけ引当 | |
| PP-BULK-05 | 正常系 | `bulk-allocate-materials` | 完了計画と通常の計画を同時に指定 | 計画IDを指定 | 完了計画は対象外(引当なし)、通常の計画は引当される | |
| PP-BULK-06 | 正常系 | `bulk-allocate-materials` | 引当済みの計画 | 2回続けて実行 | 2回目は対象外で、引当が重複しない | |
| PP-BULK-07 | 異常系 | `bulk-allocate-materials` | 計画IDが空・不正 | 実行 | 400 | |

### 5.15 同一品番の計画の統合（`GET plans/merge-candidates/`・`POST plans/merge-plans/`・`POST plans/{id}/unmerge/`・`bulk-allocate-materials` の `merge`、`production/tests/test_plan_merge.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| PP-MERGE-01 | 正常系 | `merge-plans` | 同一品番・未着手の計画A(30)・B(50) | 統合 | 統合計画は数量80・所要部品合算・納期は最も早い計画。A・Bは MERGED で統合先に紐づく | |
| PP-MERGE-02 | 正常系 | `merge-candidates` | 品番の違う計画を含めて指定 | 取得 | 同一品番のグループだけ返る(納期順) | |
| PP-MERGE-03 | 異常系 | `merge-plans` | 品番が違う計画 | 統合 | 400 | |
| PP-MERGE-04 | 異常系 | `merge-plans` | 引当のある計画 | 統合 | 400 | |
| PP-MERGE-05 | 正常系 | `bulk-allocate-materials` | merge=true | 同一品番2件を指定 | 統合計画に対する結果1件(merged_from)、統合計画に合計数量で引当 | |
| PP-MERGE-06 | 正常系 | `bulk-allocate-materials` | merge 省略 | 同一品番2件を指定 | 従来どおり計画ごとに引当、統合されない | |
| PP-MERGE-07 | 正常系 | `update-progress` | 統合計画(80) | 良品70で完了 | 元計画の完了数量を納期順に A=30・B=40 で割り振り、元計画は完了 | |
| PP-MERGE-08 | 正常系 | `update-progress` | 統合計画(80) | 良品85で完了 | 余剰は最後の計画に加える(B=55) | |
| PP-MERGE-09 | 正常系 | `update-progress` | 完了済みの統合計画 | 進行中に戻す | 元計画は統合済に戻り、完了数量0 | |
| PP-MERGE-10 | 正常系 | `unmerge` | 引当前の統合計画 | 統合解除 | 元計画は未着手に戻り、統合計画は中止 | |
| PP-MERGE-11 | 異常系 | `unmerge` | 引当のある統合計画 | 統合解除 | 400 | |
| PP-MERGE-12 | 異常系 | `allocate-materials`・`update-progress` | 統合済みの元計画 | 引当・進捗更新 | 400 | |
| PP-MERGE-13 | 正常系 | `update-progress` | 統合計画 | 中止 | 元計画は未着手に戻る | |
| PP-MERGE-14 | 正常系 | 機能設定 | — | `merge_plans_on_allocation` | 既定OFF。ONに設定できる | 管理者画面から切替 |
| PP-MERGE-16 | 正常系 | `update-progress` | 統合計画 | `WH-A`/`A-05` を指定して完了 → 進行中に戻す | 元計画にも `finished_goods_warehouse=WH-A`/`finished_goods_location=A-05` を記録し、完了の取消で元計画の記録も消す | 2026-11-27 追加 |
| PP-MERGE-17 | 異常系 | `update-progress` | 統合計画の完了で按分され完了になった元計画 | 元計画を `ON_HOLD` に変更、または完了数量を変更 | 400、元計画は完了のまま、完成品在庫は変わらない（統合計画で更新する） | 2026-11-27 追加。修正前は元計画単独で完了を取り消せ、完成品在庫が二重に減っていた |
| PP-MERGE-18 | 異常系 | `update-progress` | 完了前に部品をピッキング(ISSUED)した統合計画 | 中止 | 400、元計画は統合済のまま | 2026-11-27 追加。修正前は元計画が未着手に戻り、同じ部品を二重にピッキングできた |
| PP-MERGE-19 | 異常系 | `DELETE plans/{id}/`・`issue-additional-materials` | 統合計画の完了で按分され完了になった元計画 | 削除・追加ピッキング | 400、元計画は残る | 2026-11-27 追加。修正前は `status == MERGED` だけの判定をすり抜けて削除・追加ピッキングできた |
| PP-MERGE-20 | 異常系 | `PATCH plans/{id}/`・`reset-materials` | 未着手の統合計画 | 数量・製品の変更、部品構成の初期化 | 400、所要部品は合算のまま（備考・同じ値の送信は可） | 2026-11-27 追加。修正前は元計画の合計と食い違う数量にでき、初期化で元計画の個別編集が失われた |
| PP-MERGE-21 | 異常系 | `PATCH plans/{id}/` | 統合済みの元計画 | 計画終了日時の変更 | 400（備考のみ変更可） | 2026-11-27 追加 |
| PP-MERGE-22 | 正常系 | `merge-plans` | 合算後の1個あたり所要数量が 0.0005 未満 | 統合 | 1個あたり所要数量は 0 にならず（切り上げ）、所要量は合計のまま | 2026-11-27 追加 |
| PP-MERGE-23 | 正常系 | `merge-candidates` | 同じ品番で用途が汎用の計画2件と用途 `PRD-X` の計画2件 | 取得 | 用途ごとの2グループが返り、各グループに `purpose` が入る | 2026-11-27 追加。画面のグループのキーに使う(修正前は品番だけでキーが重複した) |

## 6. シリアライザの read_only_fields 確認

| ケースID | 分類 | 対象 | 内容 |
|---|---|---|---|
| SER-01 | 正常系 | `MaterialAllocationSerializer` | `status`/`status_display`/`production_plan_name`がPATCHで無視されること |
| SER-02 | 正常系 | `WorkProgressSerializer` | `status`/`quantity_completed`/`actual_reported_quantity`/`defective_reported_quantity`がPATCHで無視されること |
| SER-03 | 正常系 | `ProductionPlanSerializer` | `status_display`がPATCHで無視されること |

## 7. 既知の懸念事項

コードレビューおよび自動テスト作成の過程で判明した実装上の懸念点。項目1・7は自動テストで実際の失敗として
再現され、**2026-07-22に修正済み**。項目2〜6はコードレビューによる推測または軽微な仕様上の
非対称性であり、現時点では未修正。

1. **【修正済み・2026-07-22】`PartsUsed`/`MaterialAllocation`に対するクエリで`@property`名を使用しており
   常に`FieldError`が発生していた**:
   `inventory`アプリで発見したものと全く同じ「Djangoモデルの`@property`（`part_code`/`material_code`等）は
   `_meta`の実フィールドではないため`QuerySet`の`.values()`/`.values_list()`/`.filter()`では解決できない」
   という不具合が、本アプリのサービス層に4箇所存在し、いずれも自動テスト作成時に実際の失敗として発見した。
   - `production/services/allocation.py`の`allocate_materials_service`: 既存引当集計
     `.values('material_code')` → `allocate-materials`アクションが**常に**（対象データの有無に関わらず）
     500エラーになっていた（PP-ALLOC-01〜07, 09, 09b全滅）。`material_id`に修正。
   - `production/services/queries.py`の`get_production_plan_required_parts`: 3箇所
     （`values_list("part_code", ...)`、`MaterialAllocation`の`material_code__in`フィルタと`.values("material_code")`）。
     `PartsUsed`が1件でも存在する生産計画に対して`required-parts`が必ず500エラーになっていた
     （PP-REQ-01, 03〜06）。いずれも`part_id`/`material_id`に修正。
   - あわせて、`rest_views.py`の`ProductionPlanViewSet.filter_queryset`が
     `self.request.query_params = params`と読み取り専用プロパティへ直接代入しており、
     `ordering=product_code`（または`-product_code`）を指定すると`AttributeError`で500になっていた
     （PP-CRUD-08）。`self.request._request.GET = params`（内部のQueryDictを直接書き換え）に修正。
   - 修正後、`script/run_tests.sh production`で全59件成功を確認済み（[reports/production.md](./reports/production.md)）。
     レポートは実行のたびに同一ファイルへ上書きされる方式のため、修正前の失敗内容の個別スナップショットは
     現在は保持していない。
2. **【修正済み・2026-09-27】`inventory.Inventory`に対する`.get()`が単一ロケーション前提**（PP-MLOC-01〜04）:
   `inventory/services.py`に切り出した共通ヘルパー(`lock_inventory_rows`/`reserve_fifo`/`consume_stock`/
   `add_stock`)を使い、引当・引当解除・出庫(change-status)・生産完了時の材料消費/復元・完成品の計上/取消の
   すべてで、同一品番+倉庫の複数棚を入庫が古い順に扱うよう修正した。完成品の減算(完了取消・完了数量の減少)は
   受注が引き当てている分を減らさない。以下は修正前の記述。

   `production/services/allocation.py`（`allocate_materials_service`, `release_material_allocation_service`,
   `update_material_allocation_status_service`）と`progress.py`（`_reverse_inventory`,
   `_adjust_inventory_for_completion`, `_consume_materials_for_plan`, `_restore_materials_for_plan`）は、いずれも
   `Inventory.objects.select_for_update().get(part_number_rel_id=..., warehouse_rel_id=...)`（または`get_or_create`）
   という、品番+倉庫のみを条件にした単一行取得を行っている。これは[01_inventory.md 既知の懸念事項2](./01_inventory.md#7-既知の懸念事項)
   で対応した「同一品番+倉庫内で棚番(location)が複数存在する」ケースと全く同じ前提の不備であり、
   同一品番・倉庫に複数ロケーションの`Inventory`行が存在する場合は`Inventory.MultipleObjectsReturned`が
   送出される（`allocate_materials_service`は広い`try/except`を持たないため未処理のまま伝播し500、
   他の関数も同様に未捕捉）。
   - 現時点では本アプリのAPIはロケーションという概念をリクエストに持たないため、`inventory`側で行った
     「Option B: 複数ロケーションにまたがる消費に対応」と同様の対応が必要かはユーザー側の運用方針次第。
   - 対応が必要になった場合は、[01_inventory.md](./01_inventory.md)の`allocate`/`issue`実装
     （`rest_views.py`の`.filter(...).order_by(F("first_received_at").asc(nulls_last=True), "location")`
     による複数ロケーション消費ロジック）を参考にできる。
3. **`allocate_materials_service`の数量バリデーションの非対称性**（PP-ALLOC-09）:
   `quantity_to_allocate <= 0`は無条件で`continue`（無視）されるが、負数の場合のみ`errors`に追加されて
   最終的に400になる。0は「エラーにも成功にもならず単に無視される」という紛らわしい仕様。
4. **【修正済み・2026-09-27】`update_progress`の例外処理での`print`使用**（`logger.exception`に置き換え済み）:
   `rest_views.py`の`update_progress`アクションは、想定外の例外を`print(traceback.format_exc())`で標準出力に
   出しているのみで、`logging`モジュールを使っていない（他のアクション・サービス層は`logger.error`等を使用）。
   本番環境でのログ収集の一貫性という観点で改善余地あり。
5. **`_consume_materials_for_plan`/`_restore_materials_for_plan`のエラー処理粒度**:
   `_consume_materials_for_plan`は対象の`MaterialAllocation`を`for`ループで処理し、個々の`Inventory.DoesNotExist`
   は`logger.error`のみでスキップして処理を継続する（＝一部の材料が消費されないまま`status=COMPLETED`が
   確定しうる）。一方、在庫不足時は`ValueError`を送出しトランザクション全体がロールバックされる、という
   挙動の非対称性がある。意図的な設計か要確認。
7. **【修正済み・2026-09-05】`ProductionPlanViewSet`/`PartsUsedViewSet`/`MaterialAllocationViewSet`/`WorkProgressViewSet`の
   `permission_classes`がコメントアウトされ、未認証でアクセス可能だった**:
   4つのViewSet全てで認証設定が無効化されており、DRFのデフォルト（`AllowAny`）が適用された結果、
   未認証のリクエストでも生産計画・使用部品・材料引当・作業進捗のCRUDおよびカスタムアクションが
   実行できてしまっていた。`permission_classes = [IsAuthenticated]`を有効化して修正済み。
