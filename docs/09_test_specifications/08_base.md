# テスト仕様書: ベース機能 (base)

## 1. 対象範囲

`base`はDjangoプロジェクトの設定パッケージ（`ROOT_URLCONF = "base.urls"`、`DJANGO_SETTINGS_MODULE=base.settings`、
`wsgi.py`/`asgi.py`/`celery.py`）であると同時に、`INSTALLED_APPS`に`"base.apps.BaseConfig"`として登録された
**実体を持つDjangoアプリ**でもある。本書は後者、すなわち`base`アプリ自身が提供するモデル・API
（DRF `APIView`/`ModelViewSet`、`base/api.py`）を対象とする。

- 対象: アプリ情報 (`AppInfoView`)、ヘルスチェック (`HealthCheckView`)、動的フィールド定義取得
  (`ModelFieldsView`)、CSV列マッピング (`CsvColumnMapping`/`CsvColumnMappingViewSet`、CSVテンプレート生成・
  CSVインポートパイプライン・`AsyncTask`によるタスク進捗ポーリング)、モデル項目表示設定
  (`ModelDisplaySetting`/`ModelDisplaySettingViewSet`)、QRコードアクション
  (`QrCodeAction`/`QrCodeActionViewSet`、正規表現ディスパッチ)、基本設定 (`BaseSetting`、API未実装のモデルのみ)。
- **[00_overview.md](./00_overview.md)の記載内容の訂正**: 総則では`base`を「ダッシュボード、共通設定、
  ナビゲーション等」「実装形態: Django View」としているが、実際のコードにダッシュボード・ナビゲーション・
  HTMLテンプレートを描画する`views.py`は存在せず、`base/views.py`/`base/middleware.py`/`base/forms.py`は
  そもそも存在しない。実体はDRFのみで構成される小規模なAPIアプリであり、本書はその実装済み範囲のみを対象とする。
- **範囲外**:
  - プロジェクト設定・URLルーティング自体（`settings.py`、`urls.py`のうち各アプリへの`include()`部分）は
    機能テストの対象外。
  - `users.middleware.PasswordExpirationMiddleware`は`base`の`MIDDLEWARE`設定から参照されるが、実体は
    `users`アプリに定義されており、既に[04_users.md](./04_users.md)（USR-PWEXP-*）でテスト済みのため対象外。
  - CSVインポートの実処理（`base/tasks.py`の`import_csv_task`、Celery経由）はCeleryワーカー・Redisブローカーの
    実行を前提とするため、本書のAPIテストでは`import_csv_task.delay`/`AsyncResult`をモックし、エンドポイントの
    リクエスト〜バリデーション〜`AsyncTask`作成までの範囲のみを検証する。Celeryタスク本体の処理内容
    （CSV行ごとのモデル反映処理）は対象外。
  - `QrCodeActionViewSet.execute_action`が呼び出す`action_mark_as_received`/`action_update_inventory`は
    「仮実装」であり実際の在庫・入庫データを変更しないため、ディスパッチ（正規表現マッチ・アクション呼び出し）の
    検証に留める。

## 2. 前提・テスト環境

- 実行コマンド: `script/run_tests.sh base`
- テストクラスは`rest_framework.test.APITestCase`（モデル単体テストのみ`django.test.TestCase`）を使用し、
  `reverse("base_api:<name>")`でURL解決する。
- `base`の各ViewSet（`CsvColumnMappingViewSet`、`QrCodeActionViewSet`、`ModelDisplaySettingViewSet`）は
  `master`/`quality`/`machine`とは異なり**`CustomSuccessMessageMixin`を使用していない**。標準のDRF
  `ModelViewSet`の応答形式（listは`{"data": ...}`ではなくプレーンな配列、`destroy()`は
  204 No Content）である点に注意。
- 各ViewSetの既定`permission_classes`は`[IsAdminUser]`（`is_staff=True`のユーザーのみ）だが、
  `CsvColumnMappingViewSet`の`csv_template`/`import_csv`/`get_task_status`/`cancel_task`、
  `QrCodeActionViewSet`の`execute_action`は`get_permissions()`/`@action(permission_classes=...)`により
  `IsAuthenticated`（一般ユーザーでも可）へ降格されている。`ModelDisplaySettingViewSet`の参照（`list`/`retrieve`）も、
  一覧画面が表示列を決めるために参照するため`IsAuthenticated`へ降格されている（変更系は`IsAdminUser`のまま）。
  `AppInfoView`/`HealthCheckView`は`AllowAny`。
- Celery連携（`import_csv_task.delay`/`AsyncResult(...).revoke(...)`）は`unittest.mock.patch`でモックする
  （テスト実行環境では`redis`コンテナが起動されないため、モックしない場合接続エラーになる）。

## 3. モデル仕様まとめ（テスト観点の根拠）

| モデル | 参照 | テスト上の要注意点 |
|---|---|---|
| `BaseSetting` | `models.py:48-72` | `name`は`unique=True`。シリアライザ・ViewSet・URLが一切存在せず、Django管理画面からのみ操作可能。モデル単体でのみテスト可能。 |
| `CsvColumnMapping` | `models.py:75-115` | `(data_type, csv_header)`、`(data_type, model_field_name)`に`unique_together`。シリアライザの`Meta.validators = []`（bulk-save用にUniqueTogetherValidatorを無効化する目的）が標準CRUDにも適用されてしまっていた（既知の懸念事項1参照、修正済み）。 |
| `ModelDisplaySetting` | `models.py:118-165` | `(data_type, model_field_name)`に`unique_together`。`CsvColumnMapping`と同様の`validators = []`問題があった（修正済み）。 |
| `QrCodeAction` | `models.py:168-228` | `name`は`unique=True`。`ACTION_TYPE_CHOICES`は現在`"regex"`のみだが、クラスdocstringには削除済みの`"script"`タイプの説明が残ったまま（既知の懸念事項3）。 |
| `AsyncTask` | `models.py:231-261` | `task_id`は`unique=True`。シリアライザ・ViewSet・URLは存在せず、`CsvColumnMappingViewSet`の内部処理からのみ生成・参照される。モデル単体でのみテスト可能。 |

## 4. 既存自動テストの状況

`base`には`tests.py`も`tests/`パッケージも一切**存在しなかった**（他の6アプリは全て`tests/`パッケージを
持つ中、`base`のみテストがゼロの状態だった）。本書はこのギャップを埋めることを主目的とする。

## 5. テストケース一覧

### 5.1 アプリ情報・ヘルスチェック（`base/tests/test_app_info_health.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-INFO-01 | 正常系 | `GET base/info/` | - | 未認証で呼び出し | 200、`{"version": ...}` | `AllowAny` |
| BASE-INFO-02 | 正常系 | `GET base/health/` | - | 未認証で呼び出し | 200、`{"status": "ok"}` | `AllowAny` |

### 入庫・出庫の予定日の初期値（`base/schedule-date-defaults/`）

| ID | 区分 | 対象 | 条件 | 期待結果 |
|---|---|---|---|---|
| BASE-SCHDATE-01 | 正常系 | GET | 未設定 | 200、開始・終了とも `null`（指定なし） |
| BASE-SCHDATE-02 | 正常系 | PUT→GET | 開始 -7、終了 14 | 200、保存した値が返る |
| BASE-SCHDATE-03 | 正常系 | PUT | 開始を `null` | 開始のみ指定なしに戻り、終了は保持 |
| BASE-SCHDATE-04 | 異常系 | PUT | 文字列・小数・真偽値・±3660超 | 400、保存されない |
| BASE-SCHDATE-05 | 異常系 | PUT | 開始 > 終了 | 400 |
| BASE-SCHDATE-06 | 権限 | GET/PUT | 一般ユーザー | GETは200、PUTは403 |
| BASE-SCHDATE-07 | 権限 | GET | 未認証 | 401 |
| BASE-PKSEARCH-01 | 正常系 | GET | 未設定 | 200、従来の検索対象（使用用途は含まない）が返る |
| BASE-PKSEARCH-02 | 正常系 | PUT→GET | 用途・完成品品番 | 200、選択した項目が選択肢の順で返る |
| BASE-PKSEARCH-03 | 正常系 | PUT | 空配列 | 200、検索対象なし |
| BASE-PKSEARCH-04 | 異常系 | PUT | 文字列・未知の項目・数値・null | 400 |
| BASE-PKSEARCH-05 | 権限 | GET/PUT | 一般ユーザー | GETは200、PUTは403 |
| BASE-PKSEARCH-06 | 権限 | GET | 未認証 | 401 |

### スマホ入庫実行後の処理（`base/receipt-location-check/`、`base/tests/test_receipt_location_check.py`）

| ID | 区分 | 対象 | 条件 | 期待結果 |
|---|---|---|---|---|
| BASE-RCPCHK-01 | 正常系 | GET | 未設定 | 200、`{"mode": "none"}`（そのまま入庫） |
| BASE-RCPCHK-02 | 正常系 | PUT→GET | strict / warn / none | 200、保存した値が返る |
| BASE-RCPCHK-03 | 異常系 | PUT | 未知の文字列・空文字・null・数値 | 400 |
| BASE-RCPCHK-04 | 権限 | GET/PUT | 一般ユーザー | GETは200、PUTは403 |
| BASE-RCPCHK-05 | 権限 | GET | 未認証 | 401 |

### モバイル画面の表示設定（`base/mobile-menu/`、`base/tests/test_mobile_menu.py`）

スマホのホームとメニューに出す機能の表示・並び順（キー `goods_receipt` / `picking` / `goods_issue` / `location_transfer`）と、各画面の項目設定。

| ID | 区分 | 対象 | 条件 | 期待結果 |
|---|---|---|---|---|
| BASE-MMENU-01 | 正常系 | GET | 未設定 | 200、4項目が既定の順ですべて表示 |
| BASE-MMENU-02 | 正常系 | PUT→GET | 一部の項目だけを指定 | 指定した順・表示で保存し、残りは表示ありで末尾に足す |
| BASE-MMENU-03 | 異常系 | PUT | 一覧以外・未知のキー・`visible` なし・重複 | 400 |
| BASE-MMENU-04 | 権限 | GET/PUT | 一般ユーザー | GETは200、PUTは403 |
| BASE-MMENU-05 | 正常系 | `model-display-settings` | `goods_receipt_mobile` / `goods_issue_mobile` / `location_transfer_mobile` | 一括保存でき、同じ設定を取得できる |

### 用語の呼び方の設定（`base/terminology/`、`base/tests/test_terminology.py`）

部品・ピッキング・出庫の3語（キー `part` / `picking` / `issue`）の呼び方を設定する。「入出庫」は置き換えない。

| ID | 区分 | 対象 | 条件 | 期待結果 |
|---|---|---|---|---|
| BASE-TERM-01 | 正常系 | GET | 未設定 | 200、`{"part": "部品", "picking": "ピッキング", "issue": "出庫"}` |
| BASE-TERM-02 | 正常系 | PUT→GET | `part` に `" 材料 "` | 200、前後の空白を除いた `材料` が返る |
| BASE-TERM-03 | 異常系 | PUT | 空・空白のみ・11文字以上・文字列以外・未指定 | 400、保存されない |
| BASE-TERM-03b | 正常系 | PUT | `picking` と `issue` のみ | 200、指定した2語だけ変わり `part` は保持 |
| BASE-TERM-04 | 権限 | GET/PUT | 一般ユーザー | GETは200、PUTは403 |
| BASE-TERM-05 | 権限 | GET | 未認証 | 401 |
| BASE-TERM-06 | 正常系 | `apply_terms` / `lazy_terms` | 3語を変更 | メッセージ中の語が置き換わり、「入出庫」は変わらない |
| BASE-TERM-07 | 正常系 | `apply_terms` | ピッキングと出庫を入れ替え | 1回の走査で置き換え、二重に置換されない |

### 5.2 モデルフィールド定義取得（`ModelFieldsView`、`base/tests/test_model_fields.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-MODELFIELDS-01 | 正常系 | `GET base/model-fields/?data_type=item` | 管理者 | 取得 | 200、`master.Item`のフィールド一覧 | |
| BASE-MODELFIELDS-02 | 異常系 | `GET base/model-fields/` | 管理者 | `data_type`未指定 | 400 | |
| BASE-MODELFIELDS-03 | 異常系 | `GET base/model-fields/?data_type=customer` | 管理者 | 取得 | 400（`Invalid data_type`） | 既知の不具合：`customer`は`models.DATA_TYPE_CHOICES`上は正式な選択肢だが、`api.py`内のローカルマッピングに含まれていない |
| BASE-MODELFIELDS-04 | 異常系 | `GET base/model-fields/` | 未認証 | 呼び出し | 401 | |
| BASE-MODELFIELDS-05 | 異常系 | `GET base/model-fields/` | 一般ユーザー | 呼び出し | 403 | `IsAdminUser` |
| BASE-MODELFIELDS-06 | 正常系 | `GET base/model-fields/?data_type=purchase_order` | 管理者 | 取得 | 200、外部キーは参照先コードの `<フィールド名>_id`（例: `part_number_rel_id`）で返り、別名・実フィールド名では返らない | CSVマッピング用。2026-11-27 変更（修正前は外部キーを返さず、保存で外部キーのマッピングが消えていた） |
| BASE-MODELFIELDS-07 | 正常系 | `GET base/model-fields/?data_type=purchase_order&include_relations=true` | 管理者 | 取得 | 200、別名を持つ外部キーが別名（`supplier`/`part_number`/`warehouse`）で返り、実フィールド名（`supplier_rel`）は含まれない。別名を持たない外部キー（入庫実績の`operator`/`purchase_order`）は含まれない | 一覧画面の表示設定用 |
| BASE-MODELFIELDS-08 | 正常系 | `GET base/model-fields/?data_type=purchase_order`（受注・生産計画も同様） | 管理者 | 取得（`include_relations`なし） | 200、CSVマッピング用に用途コード（別名`purpose`）が含まれる。実フィールド名`purpose_rel`・`purpose_rel_id`は含まれない。他のデータ種別（品目等）には含まれない | `base/tests/test_model_fields.py` |
| BASE-MODELFIELDS-09 | 正常系 | `GET base/model-fields/?data_type=unit_cost`（生産計画も同様） | 管理者 | 取得 | `item_id`・`product_id` が含まれ、`merged_into_id`・`parent_plan_id`・`purpose_rel_id` は含まれない（用途は別名 `purpose`） | 2026-11-27 追加。修正前は外部キーが返らず、マッピング画面で保存すると初期投入の `item_id`・`product_id` が消えていた |

### 5.3 CSV列マッピング CRUD（`CsvColumnMappingViewSet`、`base/tests/test_csv_column_mapping.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-CSVMAP-01 | 正常系 | `GET csv-mappings/` | 管理者 | 一覧取得 | 200、プレーンな配列（`CustomSuccessMessageMixin`不使用） | |
| BASE-CSVMAP-02 | 正常系 | `POST csv-mappings/` | 管理者 | 有効なデータで作成 | 201 | |
| BASE-CSVMAP-03 | 異常系 | `POST csv-mappings/` | `(data_type, csv_header)`重複、管理者 | 作成 | 400 | 【修正済み】以前は未処理の`IntegrityError`（500）だった |
| BASE-CSVMAP-04 | 正常系 | `PATCH csv-mappings/{id}/` | 管理者 | `order`を更新 | 200 | |
| BASE-CSVMAP-05 | 正常系 | `DELETE csv-mappings/{id}/` | 管理者 | 削除 | 204 | 標準DRF形式（`master`/`quality`の200とは異なる） |
| BASE-CSVMAP-06 | 異常系 | `GET csv-mappings/` | 未認証 | 呼び出し | 401 | |
| BASE-CSVMAP-07 | 異常系 | `GET csv-mappings/` | 一般ユーザー | 呼び出し | 403 | |

### 5.4 CSVテンプレート生成（`csv-template` action）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-CSVTEMPLATE-01 | 正常系 | `GET csv-mappings/csv-template/?data_type=item` | 一般ユーザー、有効なマッピングが存在 | 取得 | 200、`text/csv; charset=utf-8-sig`、BOM付きCSV | `IsAdminUser`から`IsAuthenticated`へ降格 |
| BASE-CSVTEMPLATE-02 | 異常系 | 同上 | 一般ユーザー | `data_type`未指定 | 400 | |
| BASE-CSVTEMPLATE-03 | 異常系 | 同上 | 未認証 | 呼び出し | 401 | |

### 5.4.1 CSV書き出し・Excel編集後の取り込み（`csv-export` action、`base/tests/test_csv_export_roundtrip.py`）

Excelでの保存を、CP932・CRLF・末尾の空カンマ行・日時/数値の表示形式変換・セル内改行として再現して検証する。

| ID | 種別 | 内容 | 期待結果 |
|---|---|---|---|
| BASE-CSVEXPORT-01 | 正常系 | 既存データを書き出す | BOM付きUTF-8、ヘッダー＋全行 |
| BASE-CSVEXPORT-02 | 正常系 | 書き出し→Excel保存(CP932)→未編集で取込 | 全件updated、データ不変、末尾空行は件数外 |
| BASE-CSVEXPORT-03 | 正常系 | 「CSV UTF-8」で保存して取込 | 編集内容が反映される |
| BASE-CSVEXPORT-04 | 正常系 | 1行の2セルだけ編集して取込 | その行の該当列のみ更新(セル内改行は保持)、他行は不変 |
| BASE-CSVEXPORT-05 | 正常系 | 変更行・変更列のみのCSVを取込 | 指定した行・列のみ更新、他は不変 |
| BASE-CSVEXPORT-06 | 正常系 | Excelで行を追加して取込 | 新規作成される |
| BASE-CSVEXPORT-07 | 正常系 | `1,000` / `1.00E+03` / 全角数字 / `7.0` | 整数として解釈 |
| BASE-CSVEXPORT-08 | 異常系 | 整数項目に `2.5` / `abc` | 行ごとにエラー、他は継続 |
| BASE-CSVEXPORT-09 | 異常系 | 空行・カンマだけの行を挟んだエラー行 | エラー行番号がExcelの行番号と一致 |
| BASE-CSVEXPORT-10 | 異常系 | ヘッダーが全く一致しない | ヘッダー不一致のエラー |
| BASE-CSVEXPORT-11 | 正常系 | ヘッダーの前後に空白 | 照合できる |
| BASE-CSVEXPORT-12 | 正常系 | 単価の桁区切り、日時の `2025/1/5 9:00` 形式 | 値が変わらず取り込まれる |
| BASE-CSVEXPORT-13 | 異常系 | UTF-8/CP932どちらでもない | 文字コードエラー |
| BASE-CSVEXPORT-14 | 異常系 | `data_type`未指定・対象外・マッピング無し・未認証 | 400 / 400 / 400 / 401 |

### 5.5 CSVインポート・非同期タスク（`import-csv`/`csv-import-status`/`csv-import-cancel`、Celeryはモック）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-IMPORTCSV-01 | 正常系 | `POST csv-mappings/import-csv/?data_type=item` | 一般ユーザー | CSVファイルをmultipartで送信（`import_csv_task.delay`をモック） | 202、`task_id`、`AsyncTask`がDBに作成される | `IsAdminUser`から`IsAuthenticated`へ降格 |
| BASE-IMPORTCSV-02 | 異常系 | 同上 | 一般ユーザー | `data_type`未指定 | 400 | |
| BASE-IMPORTCSV-03 | 異常系 | 同上 | 一般ユーザー | `csv_file`未添付 | 400 | |
| BASE-TASKSTATUS-01 | 正常系 | `GET csv-import-status/{task_id}/` | 一般ユーザー、`AsyncTask`が存在 | 取得 | 200、`status`/`progress`等 | |
| BASE-TASKSTATUS-02 | 異常系 | 同上 | 一般ユーザー | 存在しない`task_id` | 404 | |
| BASE-TASKSTATUS-03 | 正常系 | `POST csv-import-cancel/{task_id}/` | 一般ユーザー、`PENDING`状態の`AsyncTask`（`AsyncResult`をモック） | キャンセル | 200、`AsyncTask.status`が`REVOKED`に変わる | |
| BASE-TASKSTATUS-04 | 異常系 | 同上 | 一般ユーザー、`SUCCESS`状態の`AsyncTask` | キャンセル | 400（既に完了済み） | |
| BASE-TASKSTATUS-05 | 異常系 | `csv-import-status`・`csv-import-cancel` | 一般ユーザー、他のユーザー(管理者)が開始したタスク | 参照・キャンセル | 404、タスクは変わらない（管理者は参照できる） | 2026-11-27 追加。タスクに実行者を記録する |
| BASE-TASKSTATUS-06 | 正常系 | `csv-import-cancel` | 自分が開始した実行中のタスク、一時ファイルあり | キャンセル | 200、一時ファイルが削除される | 2026-11-27 追加。強制終了したタスクは後始末が走らず一時ファイルが残っていた |

### 5.6 CSV列マッピング一括保存（`bulk-save` action）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-CSVBULK-01 | 正常系 | `POST csv-mappings/bulk-save/?data_type=item` | 管理者、既存マッピングが存在 | 新しいマッピング一覧で一括保存 | 200、既存分は削除され新しい内容に置き換わる | `csv_template`等とは異なりダウングレード対象外（`IsAdminUser`のまま） |
| BASE-CSVBULK-02 | 異常系 | 同上 | 一般ユーザー | 呼び出し | 403 | |

### 5.7 QRコードアクション CRUD・実行（`QrCodeActionViewSet`、`base/tests/test_qr_code_action.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-QRACTION-01 | 正常系 | `GET qr-code-actions/` | 管理者 | 一覧取得 | 200、プレーンな配列 | |
| BASE-QRACTION-02 | 正常系 | `POST qr-code-actions/` | 管理者 | 有効なデータで作成 | 201 | |
| BASE-QRACTION-02c | 異常系 | `POST qr-code-actions/` | 管理者 | 仮実装のアクション(`update_inventory`)で作成。既存の設定は同じアクションのまま更新 | 作成は400、既存の更新は200 | 2026-11-27 追加（REF-10） |
| BASE-QRACTION-03 | 異常系 | `POST qr-code-actions/` | `name`重複、管理者 | 作成 | 400 | |
| BASE-QRACTION-04 | 正常系 | `GET qr-code-actions/?is_active=false` | 有効・無効混在、管理者 | フィルタ取得 | 200、無効なもののみ | `filterset_fields = ["is_active"]` |
| BASE-QRACTION-05 | 正常系 | `DELETE qr-code-actions/{id}/` | 管理者 | 削除 | 204 | |
| BASE-QRACTION-06 | 異常系 | `GET qr-code-actions/` | 未認証 | 呼び出し | 401 | |
| BASE-QRACTION-07 | 異常系 | `GET qr-code-actions/` | 一般ユーザー | 呼び出し | 403 | |
| BASE-QREXEC-01 | 正常系 | `POST qr-code-actions/execute/` | 一般ユーザー、パターンに一致する有効なアクションが存在 | `qr_data`を送信 | 200、`{"action_name": ..., "result": ...}` | `IsAuthenticated`へ降格 |
| BASE-QREXEC-02 | 異常系 | 同上 | 一般ユーザー、一致するアクションなし | 送信 | 404 | |
| BASE-QREXEC-03 | 異常系 | 同上 | 一般ユーザー | `qr_data`未指定 | 400 | |
| BASE-QREXEC-04 | 異常系 | 同上 | 未認証 | 送信 | 401 | |

### 5.8 モデル項目表示設定 CRUD・verbose_name解決（`ModelDisplaySettingViewSet`、`base/tests/test_model_display_setting.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-MDS-01 | 正常系 | `GET model-display-settings/` | 管理者 | 一覧取得 | 200、プレーンな配列 | |
| BASE-MDS-02 | 正常系 | `POST model-display-settings/` | 管理者 | `data_type="item"`, `model_field_name="name"` | 201、`verbose_name`が実モデルのフィールドから解決される | `get_verbose_name()` |
| BASE-MDS-03 | 異常系 | `POST model-display-settings/` | `(data_type, model_field_name)`重複、管理者 | 作成 | 400 | 【修正済み】以前は未処理の`IntegrityError`（500）だった |
| BASE-MDS-04 | 境界値 | `POST model-display-settings/` | 管理者 | `data_type="goods_receipt"`, `model_field_name="remaining_quantity"` | 201、`verbose_name`が「未入庫残」（入庫処理画面の既定の列名と同じ） | 計算項目の名前(`COMPUTED_FIELD_LABELS`)。受注の `remaining_quantity` は「未出庫残」（BASE-MDS-05b） |
| BASE-MDS-05 | 境界値 | `POST model-display-settings/` | 管理者 | `data_type="inventory"`, `model_field_name="available_quantity"` | 201、`verbose_name`が「利用可能数」 | 同上 |
| BASE-MDS-06 | 正常系 | `DELETE model-display-settings/{id}/` | 管理者 | 削除 | 204 | |
| BASE-MDS-07 | 異常系 | `GET model-display-settings/` | 未認証 | 呼び出し | 401 | |
| BASE-MDS-08 | 正常系 | `GET model-display-settings/`, `GET model-display-settings/{id}/` | 一般ユーザー | 呼び出し | 200 | 【2026-09-30 変更】以前は403。一覧画面が表示列を決めるために参照するため`IsAuthenticated`へ降格 |
| BASE-MDS-09 | 異常系 | `POST`/`PATCH`/`DELETE model-display-settings/` | 一般ユーザー | 呼び出し | いずれも403、設定は変更されない | 変更は`IsAdminUser`のまま |
| BASE-MDS-10 | 正常系 | `POST model-display-settings/` | 管理者 | 外部キーの別名（`goods_receipt`の`supplier`/`part_number`/`warehouse`、`inventory`の`part_number`、`stock_movement`の`warehouse`） | 201、`verbose_name`が実フィールド（`supplier_rel`等）から解決される | |
| BASE-MDS-11 | 正常系 | `POST model-display-settings/` | 管理者 | `data_type="stock_movement"`, `model_field_name="movement_date"` | 201、`verbose_name`が「移動日時」 | 入出庫履歴は`models.DATA_TYPE_MODEL_MAPPING`に無いため、シリアライザ側で対象モデルを補っている |
| BASE-MDSBULK-01 | 正常系 | `POST model-display-settings/bulk-save/?data_type=item` | 管理者、既存設定が存在 | 一括保存 | 200、既存分は削除され新しい内容に置き換わる | |
| BASE-MDSBULK-02 | 異常系 | 同上 | 一般ユーザー | 呼び出し | 403 | |
| BASE-MDSBULK-03 | 正常系 | `POST model-display-settings/bulk-save/?data_type=production_allocation` | 管理者。モデルを持たない部品引当画面の列設定 | 列設定を一括保存し、一般ユーザーで一覧取得 | 200、保存した表示名・表示可否・順序が一般ユーザーにも参照できる | |

### 5.9 エラー応答形式の統一（`base.responses.api_exception_handler`、`base/tests/test_error_responses.py`）

| ケースID | 分類 | 対象 | 前提条件 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|---|
| BASE-ERR-01 | 異常系 | `POST master/items/` | 管理者 | 空の本文 | 400、`error`に最初の項目エラーを含むメッセージ、`errors`に項目別詳細 | `ValidationError`の変換 |
| BASE-ERR-02 | 異常系 | `GET master/items/{id}/` | 管理者 | 存在しないID | 404、`{"error": ...}` | `NotFound`の変換 |
| BASE-ERR-03 | 異常系 | `GET master/items/` | 未認証 | 呼び出し | 401、`{"error": ..., "code": "not_authenticated"}` | |
| BASE-ERR-04 | 異常系 | `GET model-fields/` | 一般ユーザー | 呼び出し | 403、`{"error": ...}` | |
| BASE-ERR-05 | 異常系 | `POST inventory/sales-orders/issue/` | 管理者 | 空の本文 | 400、`{"error": ...}` | ビューで個別に返すエラー(`error_response`) |
| BASE-ERR-06 | 異常系 | 同上 | 管理者、サービス層が想定外の例外を送出(モック) | 送信 | 500、`{"error": ...}`に例外の内容を含まない、ログにERROR出力 | |
| BASE-ERR-07 | 異常系 | `POST users/token/` | 未認証 | 誤ったパスワード | 401、`error`が日本語のメッセージ | simplejwtの例外の変換 |
| BASE-ERR-08 | 異常系 | `POST model-display-settings/bulk-save/` | 管理者 | 不正な値を含む設定 | 400、`errors`がフィールド名をキーとする | |

いずれのケースも、本文に`success`/`status`/`detail`キーが含まれないことを合わせて確認する。

### 5.10 API未実装モデルの単体テスト（`base/tests/test_models.py`）

| ケースID | 分類 | 対象 | 手順・入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|
| BASE-SETTING-01 | 正常系 | `BaseSetting.__str__` | 作成 | `name`を返す | API未実装のためモデル単体でのみ検証可能 |
| BASE-SETTING-02 | 異常系 | `BaseSetting` | `name`重複で作成 | `IntegrityError` | |
| BASE-ASYNCTASK-01 | 正常系 | `AsyncTask.__str__` | 作成 | `task_name`/`task_id`を含む文字列 | |
| BASE-ASYNCTASK-02 | 異常系 | `AsyncTask` | `task_id`重複で作成 | `IntegrityError` | |

## 6. シリアライザの read_only_fields 確認

| ケースID | 分類 | 対象 | 内容 |
|---|---|---|---|
| - | 正常系 | `CsvColumnMappingSerializer` | `read_only_fields = ["data_type_display"]`（`get_data_type_display`のCharField、`data_type`自体は書き込み可能）。 |
| - | 正常系 | `QrCodeActionSerializer` | `read_only_fields = ["id"]`のみ。他のフィールドは全て更新時も書き込み可能（`master`各モデルの`code`系フィールドのような更新時read_only化はない）。 |
| - | 正常系 | `ModelDisplaySettingSerializer` | 明示的な`read_only_fields`はなし。`verbose_name`は`SerializerMethodField`のため常にAPI応答専用（書き込み不可）。 |

## 7. 既知の懸念事項

コードレビューおよび自動テスト作成の過程で判明した実装上の懸念点。

1. **【修正済み・2026-07-23】`CsvColumnMappingSerializer`/`ModelDisplaySettingSerializer`の`Meta.validators = []`が標準CRUDにも適用され、重複データ登録時に未処理の500エラーになっていた**:
   両シリアライザとも「bulk-save時にUniqueTogetherValidatorを無効化するため」というコメント付きで
   `validators = []`が設定されていたが（`serializers.py:27`, `69`）、この設定はシリアライザクラス全体に
   適用されるため、`bulk_save`アクションだけでなく標準の`POST csv-mappings/`・`POST model-display-settings/`
   （通常のcreate/update）でも同時にUniqueTogetherValidatorが無効化されてしまっていた。その結果、
   重複データを通常のCRUD経由で登録しようとすると、DRFのバリデーションで400を返す代わりに
   `django.db.utils.IntegrityError`が未処理のまま500として露出することを自動テスト作成中に発見した
   （BASE-CSVMAP-03, BASE-MDS-03で実際に500になることを確認済み）。ユーザーへの確認の上、
   `base/api.py`に`IntegrityErrorAsBadRequestMixin`を追加し、`CsvColumnMappingViewSet`・
   `ModelDisplaySettingViewSet`の`create()`/`update()`で`IntegrityError`を捕捉して400のバリデーション
   エラーに変換するよう修正した（`master`/`quality`の`ProtectedError`ハンドリングと同様のパターン）。
   `bulk_save`アクション自体の挙動（`validators=[]`により重複チェックをスキップして`bulk_create`する）は
   変更していない。
2. **`base`アプリ自体には`@property`のORM誤用バグ・`__init__.py`欠落・migrations欠落のいずれも見つからなかった**:
   `production`/`master`で発見された`__init__.py`欠落、`machine`で発見された`migrations/`ディレクトリ自体の
   欠落のいずれも`base`には存在しない（`base`はプロジェクトのルート設定パッケージのため`migrations/`は
   最初から適切に存在する）。
3. **`QrCodeAction`モデルのdocstringが古い**:
   `models.py:168-178`のクラスdocstringは「正規表現で判定 (regex)」「スクリプトで判定 (script)」の
   2種類のアクションタイプを説明しているが、`ACTION_TYPE_CHOICES`（`models.py:180-182`）は
   マイグレーション`0014_remove_qrcodeaction_script_qrcodeaction_action_name_and_more.py`で`script`型と
   その関連フィールドが削除されて以降、`"regex"`のみとなっている。ドキュメントの整合性の問題であり、
   動作への影響はない。修正は行っていない。
4. **`api.py`内のローカル`DATA_TYPE_MODEL_MAPPING`が`models.py`の同名辞書と内容が食い違っている**:
   `models.py:28-45`のマッピングには`customer`/`work_center`/`unit_cost`が含まれるが`inventory`/
   `stock_movement`が欠けており、逆に`api.py:23-38`のローカル辞書には`inventory`/`stock_movement`が
   含まれるが`customer`/`work_center`/`unit_cost`が欠けている。この結果、`ModelFieldsView`
   （`api.py`の辞書を使用）は`data_type=customer`等で400になり（BASE-MODELFIELDS-03として実際に確認・
   記録した）、逆に`import_csv_task`（`models.py`の辞書を使用、`tasks.py:12`経由）は
   `data_type=inventory`/`stock_movement`のCSVインポートで`AttributeError`になりうる
   （`tasks.py:28`、`model_string.split(".")`を`None`に対して呼び出すため）。後者はCeleryタスク内部の
   処理であり本書のAPIテスト範囲外だが、影響として記録しておく。2つの辞書を統合する修正は
   本書のテスト作成の範囲を超えるため、今回は現状の挙動を確認・記録するに留めた。
5. **フロントエンドのCSVインポート呼び出しとバックエンドAPIの不一致（要フロントエンド側の確認）**:
   `frontend/src/services/importService.ts`は`POST /api/base/csv-import/`・
   `GET /api/base/async-tasks/{taskId}/`を呼んでいるように見えるが、`base/api_urls.py`にはそのような
   パスは存在せず、実際のエンドポイントは`POST /api/base/csv-mappings/import-csv/`・
   `GET /api/base/csv-import-status/{pk}/`である。また送信するmultipartのフィールド名も
   フロントエンドは`file`だがバックエンドは`request.FILES.get("csv_file")`を読む。バックエンドAPIの
   実装自体は正しく動作することを本書のテスト（BASE-IMPORTCSV-*）で確認済みだが、フロントエンドの
   CSVインポート画面が実際にこの経路を使っているかは別途確認が必要（本書はバックエンドAPIのみを
   対象とするため、フロントエンド側の修正要否はユーザー側の判断に委ねる）。
6. **`QrCodeActionViewSet.execute_action`が呼び出すアクション関数は仮実装**:
   `action_mark_as_received`/`action_update_inventory`（`api.py:275-282`）はいずれもQRデータをそのまま
   返すだけの仮実装であり、実際の在庫・入庫データへの反映は行われない。本書のテスト
   （BASE-QREXEC-01）はディスパッチ（正規表現マッチ・アクション呼び出し自体）の検証に留めている。

### CSVインポートの用途コード列（`base/tests/test_import_csv_task.py`）

| ケースID | 分類 | 前提条件 | 入力 | 期待結果 | 備考 |
|---|---|---|---|---|---|
| BASE-IMPORTTASK-10 | 正常系 | 発注にマッピング（`purpose`）を設定 | 用途コードあり／空欄の行 | 用途コードが設定される。空欄は用途なし（汎用） | 発注・受注・生産計画で取込可 |
| BASE-IMPORTTASK-11 | 異常系 | 同上 | 存在しない／無効な用途コードの行 | その行のみエラー（他の行は取り込まれる） | |
| BASE-IMPORTTASK-12 | 異常系 | 引当済みの受注と未引当の受注が既存 | 別の用途コードで上書き | 引当済みの受注の行はエラーで用途は変わらない。未引当は更新される | 生産計画も材料の引当がある場合は同様 |
| BASE-IMPORTTASK-20 | 正常系 | 在庫のマッピング(品番・倉庫・棚番を上書きキー、数量) | 棚番を空欄にして数量10の行を取込 | 「棚番なし」の在庫として照合・作成され、数量は在庫調整として入出庫履歴が残る | 2026-11-27 追加。修正前は数量を履歴なしで直接書き換えていた |
| BASE-IMPORTTASK-21 | 異常系 | 数量10・引当6の在庫 | 数量5、数量-1 の行を取込 | 2行ともエラー、数量は10のまま | 2026-11-27 追加 |
| BASE-IMPORTTASK-22 | 異常系 | 入庫実績(goods_receipt)のマッピング | 取込 | 失敗(入庫処理から登録するよう案内)。取込APIも400 | 2026-11-27 追加 |
| BASE-IMPORTTASK-23 | 異常系 | 内部受注 `INT-abc` が既存 | `INT-abc` の更新、`INT-new` の作成、通常の受注の作成 | `INT-` の2行はエラー、通常の受注は作成。書き出しにも `INT-` は含めない | 2026-11-27 追加 |
| BASE-IMPORTTASK-24 | 異常系 | 生産計画のマッピングに `finished_goods_warehouse`・`merged_into_id` | 取込 | 失敗(業務処理と連動する項目) | 2026-11-27 追加。外部キーは `<名前>_id` でも判定する |
| BASE-IMPORTTASK-25 | 異常系 | 完了した生産計画 | 計画数量を変更する行を取込 | エラー、数量は変わらない（画面・APIと同じ検証を通す） | 2026-11-27 追加 |
| BASE-IMPORTTASK-26 | 正常系 | 品目のマッピング(説明・リードタイムを含む) | 説明を空欄、リードタイムの列なしで取込 | 説明はクリアされ、CSVに無いリードタイムは変わらない | 2026-11-27 追加。修正前は空欄が無視され値をクリアできなかった |
| BASE-QCOUNT-01 | 性能 | 一覧API(入出庫履歴・入庫予定・出庫予定・在庫・生産計画・材料引当) | 行を2件→7件に増やす | 一覧取得のクエリ数が変わらない(N+1 にならない) | 2026-11-27 追加（`base/tests/test_list_query_counts.py`）。修正前は入庫予定50件で95クエリなど件数に比例していた |
| BASE-QCOUNT-02 | 性能 | `GET plans/allocation-overview/` | 計画を2件→7件に増やす | クエリ数が変わらない | 2026-11-27 追加。修正前は計画ごとに4クエリ |
| BASE-WFVIS-01 | 正常系 | `GET`/`PUT base/workflow-visibility/` | 一般ユーザー・管理者 | 一般ユーザーで参照・変更、管理者で変更、不正な値 | 参照は全員可(既定は visible)、変更は管理者のみ(一般は403)、不正な値は400、保存した値が他のユーザーにも返る | 2026-11-27 追加 |
| BASE-CSVINJ-01 | 異常系 | CSV書き出しの値 | — | `=`・`+`・`-`・`@` で始まる文字列、負の数値、普通の文字列 | 文字列は先頭に `'` を付けて書き出し(表計算ソフトで数式として実行されない)、取り込みでは外して元の値に戻す。数値の負数・普通の文字列はそのまま | 2026-11-27 追加（REF-06） |
| BASE-RCACHE-01 | 性能 | 用語・機能設定の取得 | リクエスト中 | 用語の置き換えと機能設定の参照を5回ずつ、その後に用語を変更 | 問い合わせは1回、変更後は同じリクエストでも新しい呼び方。リクエストの外ではキャッシュしない | 2026-11-27 追加（REF-05） |
| BASE-DOMAINERR-01 | 異常系 | 例外ハンドラ | — | ビューで捕まえていない InventoryServiceError(409)・MixedPurposeWarning | 500 にならず、`{"error": ...}`(用途混在は `code: mixed_purpose`)で返る | 2026-11-27 追加（REF-04） |
