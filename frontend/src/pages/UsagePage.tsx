import React from 'react';
import styles from './UsagePage.module.css';
import { NavIconName } from '../config/navigationConfig';
import { NavIcon } from '../components/NavIcon';
import { registerTermTarget } from '../utils/terms';
import ManualFlow, { ManualRelations } from './ManualFlow';
import { buildQuery, findRanges, matchesQuery, normalize, type QueryToken } from '../utils/manualSearch';

// 画面キャプチャは `npm run capture:manual` で public/manual/ に再生成できます
interface ManualShot {
  src: string;
  caption: string;
}

interface ManualSection {
  id: string;
  categoryLabel?: string;
  categoryColor?: string;
  title: string;
  summary: string;
  shots: ManualShot[];
  steps: string[];
  notes?: string[];
}

const SECTIONS: ManualSection[] = [
  {
    id: 'login',
    title: 'ログイン',
    summary: '専用IDとパスワードを入力してログインし、生産ナビの各種機能を利用します。',
    shots: [
      { src: '/manual/01-login.png', caption: 'ログイン画面' },
      { src: '/manual/02-login-captcha.png', caption: '画像認証（連続失敗時）' },
    ],
    steps: [
      '① 「ID」と「パスワード」を入力します。',
      '② 「ログイン」ボタンを押すと、トップページが表示されます。',
      '③ 連続してログインに失敗した場合は、画像認証が表示されます。画像内の文字を入力してログインしてください（「別の画像」で切替可能）。',
    ],
    notes: [
      'アカウントをお持ちでない場合は、システム管理者にユーザー作成を依頼してください。',
      '連続して一定回数失敗するとアカウントが一時ロックされます。急ぎの場合は管理者にロック解除を依頼してください。',
    ],
  },
  {
    id: 'menu',
    title: 'トップページと業務ナビゲーション',
    summary: '全体業務フロー（フロー①・フロー②）やカテゴリ別リボン、右上のメニューから目的の画面へ迷わず移動できます。',
    shots: [
      { src: '/manual/03-top.png', caption: 'トップページ（業務ナビゲーション）' },
      { src: '/manual/04-menu.png', caption: 'サイドメニューを開いた状態' },
    ],
    steps: [
      '① トップページの「フロー①（データ投入から入庫まで）」または「フロー②（生産から出庫まで）」を選ぶと、業務の推奨ステップ順に画面が案内されます。',
      '② 画面上部の「管理カテゴリリボン（在庫管理・生産管理・品質管理・設備管理・管理者設定）」から、各管理機能や業務ステップを直接切り替えられます。',
      '③ 画面右上の「≡」ボタンを押すとサイドメニューが開き、全メニュー一覧やバージョン確認、ログアウトが行えます。',
    ],
    notes: [
      '各画面の上部には「①②③の操作手順ガイド」と「前後の関連画面へ進むリンク」が常に表示されており、迷わず作業できます。',
      '「管理者メニュー」は、スタッフ権限またはスーパーユーザー権限を持つユーザーにのみ表示されます。',
      'スマートフォンからアクセスした場合は、自動的に現場用のモバイル専用画面（/mobile）へ切り替わります。',
    ],
  },
  {
    id: 'inventory-inquiry',
    title: '在庫照会',
    summary: '倉庫・棚番ごとの現在庫数・引当数・利用可能数を検索・確認し、棚番移動や在庫修正を行います。',
    shots: [
      { src: '/manual/05-inventory-inquiry.png', caption: '在庫照会画面' },
      { src: '/manual/06-inventory-move-modal.png', caption: '在庫の倉庫・棚番移動モーダル' },
    ],
    steps: [
      '① 検索欄に品番・品名・倉庫・棚番などを入力し、「検索」を押して対象を絞り込みます。',
      '② 保管場所や倉庫を移動する場合は、行右側の「移動」を押し、移動数量・移動先倉庫・移動先棚番を入力して「移動実行」を押します。',
      '③ 棚卸等で実在庫や棚番を直接修正する場合は、行の「修正」を押し、正しい場所・在庫数を入力して保存します。',
    ],
    notes: [
      '「利用可能数」は、現在庫数から生産計画などで引当済みの数量を差し引いた、新規に使える残数です。',
      '移動や修正を行うと、その内容が自動的に「入出庫履歴」へ記録されます。',
    ],
  },
  {
    id: 'stock-movement-history',
    title: '入出庫履歴',
    summary: '入庫・出庫・生産使用・完成品入庫・在庫調整など、すべての在庫変動履歴を追跡・検索します。',
    shots: [
      { src: '/manual/07-stock-movement-history.png', caption: '入出庫履歴画面' },
    ],
    steps: [
      '① 期間・品番・倉庫などを入力して「検索」を押します。',
      '② 「入庫」「出庫」「生産使用」「生産完了入庫」「在庫調整」のボタンを押して、表示したい移動種別を絞り込みます。',
      '③ 移動日時・品番・移動タイプ・数量・記録者・参照ドキュメント（発注番号や計画番号）などの詳細履歴を確認します。',
    ],
    notes: [
      'いつ・誰が・どの計画や発注に基づいて在庫を移動したかを正確に確認・追跡できます。',
    ],
  },
  {
    id: 'shipment-schedule',
    title: '出庫予定',
    summary: '未出庫の受注（出庫予定）一覧を確認し、出荷期日や残数量を把握します。',
    shots: [
      { src: '/manual/08-shipment-schedule.png', caption: '出庫予定一覧' },
    ],
    steps: [
      '① 出庫予定一覧で受注番号・製品名・出荷予定数量・済数量・残数量・出庫予定日を確認します。',
      '② 在庫が準備できている受注は、右上の「出庫処理へ進む」を押してピッキング・出庫登録を行います。',
      '③ 在庫が不足している場合は、「＋ 生産計画を作成」を押して新規の製造計画を登録します。',
    ],
    notes: [
      '外部システムから連携された出庫予定もこの一覧に表示されます。',
      '実際の出庫作業は「出庫処理」画面（またはモバイル専用画面）で行います。',
    ],
  },
  {
    id: 'goods-receipt',
    title: '入庫処置（受入・入庫登録）',
    summary: '入荷した部品の予定一覧から「入庫処理」を押し、入庫数量・倉庫・棚番を確定して実在庫へ反映します。',
    shots: [
      { src: '/manual/09-goods-receipt.png', caption: '入庫処置一覧' },
      { src: '/manual/10-goods-receipt-modal.png', caption: '入庫処理の登録モーダル' },
    ],
    steps: [
      '① 未入庫の発注（入庫予定）一覧を確認します（状態タブで「未入庫」「一部入庫」の絞り込みも可能）。',
      '② 入荷した行の右側にある「入庫処理」ボタンを押します。',
      '③ 今回の入庫数量・入庫倉庫・棚番を確認または入力し、「入庫を確定する」を押します（実在庫へ即時反映されます）。',
    ],
    notes: [
      '発注数量の一部のみが届いた場合は、届いた数量だけを入庫確定すると「一部入庫」となり、残りの数量を引き続き後日入庫できます。',
      '実在庫を動かさずに納品日・納品数の控えのみを記録したい場合は、「納品記録」ボタンから記録できます。',
    ],
  },
  {
    id: 'goods-issue',
    title: '出庫処理（出庫登録・ロケーション地図）',
    summary: '出庫予定一覧から保管棚を倉庫マップで確認し、出庫数量を入力して実在庫から引き落とします。',
    shots: [
      { src: '/manual/11-goods-issue.png', caption: '出庫処理一覧' },
      { src: '/manual/12-goods-issue-map.png', caption: '出庫ロケーション地図モーダル' },
    ],
    steps: [
      '① 一覧で出庫対象の受注番号・品目・倉庫・予定数量・未出庫残数を確認します。',
      '② 保管場所を確認したい場合は「地図で確認」を押すと、倉庫レイアウト図上の棚番位置がハイライト表示されます。',
      '③ 行の「出庫」ボタンを押し、出庫数量・倉庫・棚番を確認して確定します（実在庫から引き落とされます）。',
    ],
    notes: [
      '「地図で確認」を利用するには、あらかじめ管理者が「倉庫レイアウト管理」で倉庫と棚番を配置しておく必要があります。',
    ],
  },
  {
    id: 'production-plan',
    title: '生産計画（部品構成の確認・部品引当・中間品手配）',
    summary: '生産計画の検索・詳細確認、部品構成の確認、中間品の手配、および必要部品の部品引当を行います。',
    shots: [
      { src: '/manual/13-production-plan.png', caption: '生産計画一覧' },
      { src: '/manual/14-production-plan-intermediates.png', caption: '中間品の手配モーダル' },
      { src: '/manual/15-production-plan-allocate.png', caption: '部品引き当てモーダル' },
    ],
    steps: [
      '① 計画名・製品コード・ステータスなどで検索し、対象の生産計画を確認します。',
      '② 「部品引当」を押し、必要部品ごとに引当元倉庫と数量を指定して「引き当て実行」を押します（引当済み在庫としてキープされます）。',
      '③ 中間品を含む計画では「中間品」を押し、子計画を立てて製造するか在庫の中間品を使用するかを手配します。小計画を作らない計画（材料まで展開済み）では、中間品の手配は不要なため「中間品」ボタンは表示されません。',
    ],
    notes: [
      '製造時の不良やロスで追加の部品が必要になった場合は、「追加ピッキング」ボタンから理由を記録して追加ピッキングが可能です。',
      '新規の生産計画登録は「データ投入」画面またはCSV一括登録から行えます。',
    ],
  },
  {
    id: 'bom-master',
    title: '使用部品マスター（BOM管理・多階層展開）',
    summary: '製品・中間品の製造に必要な子部品（中間品を含む）と員数（1個あたりの所要数量）を登録し、多階層展開で確認します。',
    shots: [
      { src: '/manual/16-bom-master.png', caption: '使用部品マスター管理' },
      { src: '/manual/17-bom-explode.png', caption: '部品構成の展開（多階層）モーダル' },
    ],
    steps: [
      '① 「新規登録」を押し、親品目（完成品・中間品）、使用部品（中間品を含む）、所要数量を入力して保存します。',
      '② 行の「構成展開」ボタンを押すと、多階層ツリーと最下位部品ごとの合計所要量が一目で確認できます。',
      '③ 構成内容の修正は行の「変更」、削除は「削除」から行います。',
      '④ 一覧は1ページ25件です。親品目・使用部品のコードや名称（一部でも可）を入力して「検索」を押すと絞り込めます。',
    ],
    notes: [
      '親品目と子品目が循環するような構成（循環参照）は登録できません。',
      '登録した部品構成は、新しく作る生産計画にコピーされます。既存の生産計画には自動では反映されません。',
      'BOMの変更を未着手の生産計画へ反映するには、管理者が「管理者メニュー ＞ 部品構成の一括読み込み直し」を使います。',
    ],
  },
  {
    id: 'material-allocation',
    title: '順立て（ピッキング）一覧',
    summary: '完成品を選択し、紐づく部品のピッキングや未使用分の倉庫在庫への返却・引当解除を行います。',
    shots: [
      { src: '/manual/18-material-allocation.png', caption: 'ステップ1：ピッキング対象の完成品を選択' },
      { src: '/manual/18b-material-allocation-items.png', caption: 'ステップ2：紐づく部品のピッキング' },
    ],
    steps: [
      '① 【ステップ1】完成品カードの一覧から対象を選びます（コード・品名・計画名やラインで絞り込み可能。「全件表示」で全体を横断確認できます）。',
      '② 【ステップ2】選んだ完成品に紐づく部品の引当数量・保管場所を確認し、「ピッキング」を押して在庫から払い出します。まとめて行う場合は「未ピッキング部品を一括ピッキング」を押します。',
      '③ 現場で余った部品は「返却」で倉庫在庫へ戻し、不要になった引当は「解除」で利用可能在庫に戻します。',
    ],
    notes: [
      '生産計画画面の「追加ピッキング」から払い出された部品には「追加ピッキング」の印が表示されます。',
    ],
  },
  {
    id: 'parts-supply-simulation',
    title: '部品供給試算（所要量・過不足シミュレーション）',
    summary: '複数の生産計画を納期順に並べ、現在庫と入荷・生産見込みで部品が足りるかを自動試算し、発注期限を事前把握します。',
    shots: [
      { src: '/manual/19-parts-supply-simulation.png', caption: '部品供給試算画面' },
    ],
    steps: [
      '① 対象にする生産計画のステータス（未着手・進行中など）を選択し、「シミュレーション実行」を押します。',
      '② 「生産計画別の生産可否（納期順）」で、各計画が生産可能か供給不足かを確認します。',
      '③ 「部品別 供給状況」で、部品ごとの不足数量・不足発生日・リードタイムを考慮した発注期限を確認し、調達手配を行います。',
    ],
    notes: [
      '中間品を作る計画がある場合、その完了予定分も入荷見込みとして自動計算されます。',
      '発注期限を過ぎている部品には「期限超過」のアラートが表示されます。',
    ],
  },
  {
    id: 'work-progress',
    title: '作業進捗（進捗更新・完了登録・完成品入庫）',
    summary: '生産計画の作業ステータス（未着手・進行中・完了・保留・中止）と、完了時の製作数・良品数・不良数を登録します。',
    shots: [
      { src: '/manual/20-work-progress.png', caption: '作業進捗一覧' },
      { src: '/manual/21-work-progress-modal.png', caption: '作業進捗・完了登録モーダル' },
    ],
    steps: [
      '① 一覧またはステータスフィルターから対象の生産計画を確認します。',
      '② 行右側の「進捗・完了登録」ボタンを押して進捗モーダルを開きます。',
      '③ ステータス（進行中・完了など）を選び、「完了」時は製作数量・NG数量と、完成品の入庫倉庫・棚番を入力して「進捗を保存する」を押します。',
    ],
    notes: [
      'ステータスを「完了」にして登録すると、OK数量（製作数 − NG数）分の完成品が、指定した入庫倉庫・棚番へ自動的に入庫反映されます。',
      '入庫倉庫・棚番の初期値は品番マスタのデフォルト入庫倉庫・棚番です（未登録の場合は既定の完成品倉庫）。',
      '完了後に数量を変更する場合、入庫倉庫・棚番は変更できません。変更する場合は、いったん完了を取り消してから完了し直してください。',
    ],
  },
  {
    id: 'quality-inspection',
    title: '品質管理（工程内検査・受入検査）',
    summary: '入荷部品の受入検査や製造工程中の検査を実施し、測定値と合否判定を記録します。',
    shots: [
      { src: '/manual/22-process-inspection.png', caption: '工程内検査画面' },
      { src: '/manual/23-inspection-result-modal.png', caption: '検査実施モーダル' },
    ],
    steps: [
      '① 「工程内検査」または「受入検査」の一覧から、実施する検査項目を選び「検査入力」を押します。',
      '② 対象品番・ロット番号・使用設備などの基本項目と、各検査項目の測定値（数値）または判定（OK/NG）を入力します。',
      '③ 総合判定を確認し、「検査結果を登録」を押して保存します。',
    ],
    notes: [
      '登録した検査結果は「点検・検査履歴」画面からいつでも検索・詳細確認できます。',
      '検査項目や合否基準値は「品質管理 ＞ マスター作成」で登録・編集します。',
    ],
  },
  {
    id: 'quality-master',
    title: '検査マスター作成（品質管理）',
    summary: '受入検査・工程内検査・設備点検で用いる検査項目名と合否基準（規格値・上限値・下限値・定性判定）を登録します。',
    shots: [
      { src: '/manual/24-quality-master.png', caption: '検査マスター作成一覧' },
      { src: '/manual/25-quality-master-modal.png', caption: '検査項目の詳細設定モーダル' },
    ],
    steps: [
      '① 「新規登録」を押し、検査項目コード・名称・検査種別（受入／工程内／巡回）・対象物タイプを入力します。',
      '② 「測定・判定詳細」で「詳細追加」を押し、測定項目名と測定タイプ（定量測定／定性判定）を入力します。',
      '③ 定量測定では規格値（上限・下限・中心値・単位）を、定性判定では期待結果を入力して「保存」を押します。',
    ],
    notes: [
      '対象物タイプを「設備」または種別を「巡回検査」にした項目は、設備管理の「始業点検」画面にも連動して表示されます。',
    ],
  },
  {
    id: 'machine-inspection',
    title: '設備管理（始業点検・点検履歴・設備マスター）',
    summary: '稼働前の日常点検の実施、過去の点検・検査実績の監査確認、および製造設備マスターの管理を行います。',
    shots: [
      { src: '/manual/26-start-inspection.png', caption: '始業点検画面' },
      { src: '/manual/27-inspection-history.png', caption: '点検・検査履歴画面（測定値展開）' },
      { src: '/manual/28-machine-master.png', caption: '設備マスター作成画面' },
    ],
    steps: [
      '① 【始業点検】左側の設備一覧から対象設備を選び、「点検開始」からチェック結果や数値を入力して登録します。',
      '② 【点検履歴】設備や品番・判定結果で絞り込み、行をクリックして「測定値・判定結果内訳」と規格値を確認します。',
      '③ 【設備マスター】「新規設備登録」から設備番号・設備名・設置場所を入力して保存・管理します。',
    ],
    notes: [
      '日々の始業点検結果はリアルタイムに点検履歴へ蓄積され、異常の早期発見に役立ちます。',
    ],
  },
  {
    id: 'data-import',
    title: 'データ投入（マスター管理とCSV一括登録）',
    summary: '品番・倉庫・仕入先・顧客・生産計画などの基本データを、画面入力またはCSVファイルで一括登録・編集します。',
    shots: [
      { src: '/manual/29-data-import.png', caption: 'データ投入画面' },
      { src: '/manual/30-data-import-list-modal.png', caption: 'マスター一覧表示モーダル' },
    ],
    steps: [
      '① 画面から個別登録する場合は、該当カードの「新規作成」を押して必要項目を入力し保存します。',
      '② 登録済みのデータを確認・編集する場合は「一覧表示」を押し、行の「修正」「削除」から行います。',
      '③ CSVファイルで一括登録する場合は、下部の「CSVデータ一括登録」で種別を選び、テンプレートに合わせてファイルをドロップして「アップロード」を押します。',
    ],
    notes: [
      'CSVの列順や上書きキー設定は、管理者の「システム設定 ＞ CSVマッピング設定」から自由にカスタマイズ可能です。',
    ],
  },
  {
    id: 'user-settings',
    title: 'ユーザー設定',
    summary: '自分のユーザー名・メールアドレス・パスワードの変更や、個人用APIトークンの確認・再生成を行います。',
    shots: [
      { src: '/manual/31-user-settings.png', caption: 'ユーザー設定画面' },
    ],
    steps: [
      '① 「プロフィール編集」でユーザー名やメールアドレスを書き換え、「プロフィール情報を保存」を押します。',
      '② パスワードを変更する場合は、現在のパスワードと新しいパスワードを入力して「パスワードを保存」を押します。',
      '③ 個人用APIトークンが必要な場合は「表示する」で確認し、「トークンを再生成」で新しく切り替えます。',
    ],
    notes: [
      '専用ID（ログインID）はシステム管理者が管理するため、本画面からは変更できません。',
    ],
  },
  {
    id: 'admin-users-security',
    title: 'ユーザー管理・セキュリティ（管理者専用）',
    summary: 'アカウントの新規作成・編集、外部システム連携用APIトークンの制御、アカウントロック解除、アクセスログの確認を行います。',
    shots: [
      { src: '/manual/32-user-management.png', caption: 'ユーザー管理画面' },
      { src: '/manual/33-user-edit-token.png', caption: 'ユーザー編集・APIトークン管理画面' },
      { src: '/manual/34-security.png', caption: 'セキュリティ管理画面（ロック状況）' },
      { src: '/manual/35-security-logs.png', caption: 'セキュリティ管理画面（アクセスログ）' },
    ],
    steps: [
      '① 【ユーザー管理】「新規ユーザー作成」から専用ID・パスワード・アカウント区分・スタッフ権限を設定して作成します。',
      '② 【APIトークン制御】ユーザー一覧の「編集」から、接続許可IPアドレスや許可する機能スコープを安全に設定します。',
      '③ 【ロック解除】セキュリティ画面で失敗ロック中アカウントやIPを確認し、「解除」ボタンで即時解除します。',
      '④ 【アクセスログ】「アクセスログ」タブで期間やユーザーを指定して検索し、「CSV出力」で監査ログを保存します。',
    ],
    notes: [
      'スーパーユーザー権限の付与や変更は、スーパーユーザー権限を持つ管理者のみが実行できます。',
    ],
  },
  {
    id: 'admin-system-warehouse',
    title: 'システム設定・QRコード・倉庫レイアウト（管理者専用）',
    summary: '画面表示項目やCSVマッピングの変更、モバイルQRコードアクション設定、棚番QRコード作成、倉庫レイアウト図の設計を行います。',
    shots: [
      { src: '/manual/36-system-settings.png', caption: 'システム設定メニュー' },
      { src: '/manual/37-page-display-settings.png', caption: 'ページ項目表示設定' },
      { src: '/manual/38-qr-code-actions.png', caption: 'QRコードアクション設定' },
      { src: '/manual/39-shelf-qr-code.png', caption: '倉庫棚番QR作成画面' },
      { src: '/manual/40-warehouse-layout.png', caption: '倉庫レイアウト管理画面' },
    ],
    steps: [
      '① 【項目表示・CSV設定】データ種別を選び、ドラッグ＆ドロップで表示順を変えたり、表示名や検索対象を切り替えて保存します。',
      '② 【QRアクション設定】現場でQRを読み取ったときの自動処理ルール（画面遷移や品番自動入力）を設定します。',
      '③ 【倉庫棚番QR作成】倉庫と棚番を入力してQRコードを生成し、「PNGでダウンロード」して現品棚ラベルに印刷します。',
      '④ 【倉庫レイアウト管理】倉庫のグリッド上に棚番（ロケーション）を配置・編集し、出庫地図用のマップを作成します。',
      '⑤ 【部品構成の一括読み込み直し】部品構成がBOMマスターと異なる未着手の生産計画の差異を確認し、選んだ計画だけを読み込み直します。計画ごとに手で編集した内容は失われ、未着手の子計画は作成・減数・中止されることがあります。引当がある計画、統合計画、BOM未登録の製品の計画は対象外です。',
    ],
    notes: [
      '「システム設定 ＞ 有効機能設定」の「用語の呼び方」で、画面・説明書・メッセージに表示する「部品」「ピッキング」「出庫」の呼び方（例: 材料、払出）を変更できます。',
      'ここで作成した倉庫レイアウトや棚番QRコードは、出庫処置の「地図で確認」や現場のモバイルスキャンに連動します。',
    ],
  },
  {
    id: 'mobile',
    title: 'モバイル画面（現場専用：入庫・順立て・完成品の出庫・棚番移動）',
    summary: 'スマートフォンやハンディ端末から、カメラやバーコードリーダーによる読取を活用して入庫・順立て（ピッキング）・完成品の出庫・棚番移動を素早く行います。',
    shots: [
      { src: '/manual/41-mobile-top.png', caption: 'モバイル トップ画面' },
      { src: '/manual/42-mobile-goods-receipt.png', caption: 'モバイル 入庫処理画面' },
      { src: '/manual/43-mobile-picking.png', caption: 'モバイル 順立て・ピッキング画面' },
      { src: '/manual/44-mobile-goods-issue.png', caption: 'モバイル 完成品の出庫画面' },
      { src: '/manual/45-mobile-location-transfer.png', caption: 'モバイル 棚番移動画面' },
    ],
    steps: [
      '① ホーム（現場業務メニュー）の大きなカードから「入庫処理」「順立て・ピッキング」「完成品の出庫」「棚番移動」を選びます。',
      '② 【入庫処理】発注番号を検索（またはカメラでQRスキャン）し、「入庫処理」を押して数量・棚番を入力（棚番QR読取も可）し「入庫実行」を押します。',
      '③ 【順立て・ピッキング】完成品ごとのカードで未ピッキングの部品を確認し、「ピッキング」または「未ピッキングを一括ピッキング」を押して払い出します。',
      '④ 【完成品の出庫】出庫対象のカードを選び、保管場所を確認して出庫数量を入力し「出庫実行」を押します。',
      '⑤ 【棚番移動】倉庫と移動元の棚番を入力（またはQRスキャン）して「次へ」を押し、品番・数量・移動先棚番を入力して「移動実行」を押します。',
    ],
    notes: [
      '各入力欄の横にあるカメラアイコンを押すと端末のカメラが起動し、棚ラベルや伝票のQRコードを読み取って入力欄へ自動反映できます。',
      '入庫・出庫画面の検索欄では、バーコードリーダーで読み取る（Enterが送信される）と、管理者が設定したQRコードアクションが実行されます。一致するアクションがなければ通常の検索になります。',
      '右上の月／太陽アイコンで現場環境に合わせてダークモード／ライトモードを切り替えられます。',
    ],
  },
];

interface TocGroup {
  id: string;
  categoryLabel: string;
  categoryBadge: string;
  icon: NavIconName;
  color: string;
  bgColor: string;
  borderColor: string;
  sectionIds: string[];
}

const TOC_GROUPS: TocGroup[] = [
  {
    id: 'group-intro',
    categoryLabel: '基本操作・業務ナビ',
    categoryBadge: '全体ナビ',
    icon: 'compass',
    color: '#0284c7',
    bgColor: '#f0f9ff',
    borderColor: '#bae6fd',
    sectionIds: ['login', 'menu'],
  },
  {
    id: 'group-inventory',
    categoryLabel: '在庫管理（受入・入庫・保管・出庫）',
    categoryBadge: 'フロー① 入庫 / フロー② 出庫',
    icon: 'inventory',
    color: '#0284c7',
    bgColor: '#f0f9ff',
    borderColor: '#7dd3fc',
    sectionIds: [
      'inventory-inquiry',
      'stock-movement-history',
      'shipment-schedule',
      'goods-receipt',
      'goods-issue',
    ],
  },
  {
    id: 'group-production',
    categoryLabel: '生産管理（製造計画・部品引当・順立て（ピッキング）・進捗・BOM）',
    categoryBadge: 'フロー② 製造',
    icon: 'production',
    color: '#4338ca',
    bgColor: '#eef2ff',
    borderColor: '#c7d2fe',
    sectionIds: [
      'production-plan',
      'bom-master',
      'material-allocation',
      'parts-supply-simulation',
      'work-progress',
    ],
  },
  {
    id: 'group-quality-machine',
    categoryLabel: '品質管理・設備点検',
    categoryBadge: '品質・保全',
    icon: 'quality',
    color: '#059669',
    bgColor: '#ecfdf5',
    borderColor: '#a7f3d0',
    sectionIds: ['quality-inspection', 'quality-master', 'machine-inspection'],
  },
  {
    id: 'group-data-user',
    categoryLabel: 'データ投入・ユーザー設定',
    categoryBadge: 'マスター・設定',
    icon: 'data',
    color: '#7c3aed',
    bgColor: '#f5f3ff',
    borderColor: '#ddd6fe',
    sectionIds: ['data-import', 'user-settings'],
  },
  {
    id: 'group-admin',
    categoryLabel: '管理者専用メニュー',
    categoryBadge: '管理者限定',
    icon: 'admin',
    color: '#334155',
    bgColor: '#f8fafc',
    borderColor: '#cbd5e1',
    sectionIds: ['admin-users-security', 'admin-system-warehouse'],
  },
  {
    id: 'group-mobile',
    categoryLabel: '現場専用モバイルアプリ',
    categoryBadge: 'スマホ・現場',
    icon: 'qr',
    color: '#0284c7',
    bgColor: '#f0f9ff',
    borderColor: '#38bdf8',
    sectionIds: ['mobile'],
  },
];

registerTermTarget(SECTIONS);
registerTermTarget(TOC_GROUPS);

/** 検索語に一致した部分(同義語を含む)を強調表示する。 */
const Highlight: React.FC<{ text: string; query: QueryToken[] }> = ({ text, query }) => {
  const ranges = query.length ? findRanges(text, query) : [];
  if (!ranges.length) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([start, end], i) => {
    if (start > pos) parts.push(text.slice(pos, start));
    parts.push(<mark key={i} className={styles.hit}>{text.slice(start, end)}</mark>);
    pos = end;
  });
  if (pos < text.length) parts.push(text.slice(pos));
  return <>{parts}</>;
};

const UsagePage: React.FC = () => {
  const [searchText, setSearchText] = React.useState('');
  const query = React.useMemo(() => buildQuery(searchText), [searchText]);
  const searching = query.length > 0;
  // 画面ごとの検索対象テキスト(正規化済み)。用語設定の変更時は画面が作り直されるので再計算される
  const searchIndex = React.useMemo(() => {
    const map = new Map<string, string>();
    SECTIONS.forEach((s) => {
      map.set(s.id, normalize([s.title, s.summary, ...s.steps, ...(s.notes ?? []), ...s.shots.map((x) => x.caption)].join('\n')));
    });
    return map;
  }, []);
  const hitIds = React.useMemo(() => {
    if (!searching) return null;
    return new Set(SECTIONS.filter((s) => matchesQuery(searchIndex.get(s.id) ?? '', query)).map((s) => s.id));
  }, [searching, query, searchIndex]);
  const isShown = (id: string) => !hitIds || hitIds.has(id);

  // セクションIDから通し番号（1〜）とセクション情報を高速検索するマップ
  const sectionMap = React.useMemo(() => {
    const map = new Map<string, { section: ManualSection; index: number; group: TocGroup }>();
    SECTIONS.forEach((s, idx) => {
      const group = TOC_GROUPS.find(g => g.sectionIds.includes(s.id)) || TOC_GROUPS[0];
      map.set(s.id, { section: s, index: idx + 1, group });
    });
    return map;
  }, []);

  // スティッキーヘッダー＋リボン（約135px）に隠れないスムーズスクロール
  const handleScrollTo = (e: React.MouseEvent<HTMLAnchorElement>, targetId: string) => {
    e.preventDefault();
    const el = document.getElementById(targetId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      window.history.pushState(null, '', `#${targetId}`);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1>使い方ガイド</h1>
        <p>生産ナビの全体業務フローや各画面の操作手順、操作ポイントをわかりやすく説明します。</p>
      </div>

      <div className={styles.search} role="search">
        <input
          type="search"
          className={styles.searchInput}
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') setSearchText(''); }}
          placeholder="キーワードで探す（例: 部品を入庫したい、パスワード、QR）"
          aria-label="使い方ガイドを検索"
          id="manual-search"
        />
        {searching && (
          <button type="button" className={styles.searchClear} onClick={() => setSearchText('')}>クリア</button>
        )}
        <div className={styles.searchStatus} role="status" aria-live="polite">
          {hitIds
            ? hitIds.size > 0
              ? `${hitIds.size}件の画面・機能が見つかりました（意味の近い言葉も含めて検索しています）`
              : '該当する説明がありません。別の言葉（例: 「出荷」「材料」）や、短いキーワードでお試しください。'
            : ''}
        </div>
      </div>

      {/* 検索中は結果に集中できるよう流れ図を隠す */}
      {!searching && <ManualFlow />}

      {/* 業務カテゴリ別に整理したモダンな目次ナビゲーション */}
      <nav id="toc" className={styles.toc} aria-label="使い方ガイド目次">
        <div className={styles.tocHeader}>
          <div className={styles.tocTitleGroup}>
            <h2 className={styles.tocTitle}>
              <NavIcon name="book" size={20} />
              <span>目次（業務別インデックス）</span>
            </h2>
            <span className={styles.tocBadge}>全{SECTIONS.length}画面・機能</span>
          </div>
          <p className={styles.tocSubtitle}>
            業務フローや管理カテゴリごとに目的の操作手順を素早く探せます。各項目をクリックすると該当手順へスムーズに移動します。
          </p>
        </div>

        {/* クイックカテゴリナビ */}
        <div className={styles.tocQuickNav} aria-label="カテゴリジャンプ">
          {TOC_GROUPS.map((group) => (
            <a
              key={group.id}
              href={`#${group.id}`}
              onClick={(e) => handleScrollTo(e, group.id)}
              className={styles.tocQuickBtn}
            >
              <NavIcon name={group.icon} size={14} />
              <span>{group.categoryLabel.split('（')[0]}</span>
            </a>
          ))}
        </div>

        {/* カテゴリ別カードグリッド */}
        <div className={styles.tocGrid}>
          {TOC_GROUPS.map((group) => {
            const groupSections = group.sectionIds
              .filter(isShown)
              .map(id => sectionMap.get(id))
              .filter((item): item is { section: ManualSection; index: number; group: TocGroup } => Boolean(item));

            if (!groupSections.length) return null;
            return (
              <div
                key={group.id}
                id={group.id}
                className={styles.tocCard}
                style={{
                  '--cat-color': group.color,
                  '--cat-bg': group.bgColor,
                  '--cat-border': group.borderColor,
                } as React.CSSProperties}
              >
                <div className={styles.tocCardHeader}>
                  <h3 className={styles.tocCardTitle}>
                    <NavIcon name={group.icon} size={16} />
                    <span>{group.categoryLabel}</span>
                  </h3>
                  <span className={styles.tocCardBadge}>{group.categoryBadge}</span>
                </div>

                <ul className={styles.tocCardList}>
                  {groupSections.map(({ section, index }) => (
                    <li key={section.id}>
                      <a
                        href={`#${section.id}`}
                        onClick={(e) => handleScrollTo(e, section.id)}
                        className={styles.tocItemLink}
                      >
                        <span className={styles.tocItemNum}>
                          {index < 10 ? `0${index}` : index}
                        </span>
                        <span className={styles.tocItemText}><Highlight text={section.title} query={query} /></span>
                        <span className={styles.tocItemArrow}>›</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </nav>

      {!searching && <ManualRelations />}

      {/* 各画面・機能の詳細マニュアルセクション */}
      {SECTIONS.map((section, index) => {
        if (!isShown(section.id)) return null;
        const itemInfo = sectionMap.get(section.id);
        const group = itemInfo?.group;

        return (
          <section key={section.id} id={section.id} className={styles.section}>
            <div className={styles.sectionHeaderGroup}>
              {group && (
                <div
                  className={styles.sectionCategoryBadge}
                  style={{
                    backgroundColor: group.bgColor,
                    borderColor: group.borderColor,
                    color: group.color,
                  }}
                >
                  <NavIcon name={group.icon} size={13} />
                  <span>{group.categoryLabel}</span>
                  {group.categoryBadge && <span>・ {group.categoryBadge}</span>}
                </div>
              )}
              <h2>
                <span className={styles.sectionNo}>{index + 1}</span>
                <span><Highlight text={section.title} query={query} /></span>
              </h2>
            </div>
            <p className={styles.summary}><Highlight text={section.summary} query={query} /></p>

            <div className={section.id === 'mobile' ? styles.mobileShots : styles.shots}>
              {section.shots.map(shot => (
                <figure
                  key={shot.src}
                  className={section.id === 'mobile' ? styles.mobileFigure : styles.figure}
                >
                  <a href={shot.src} target="_blank" rel="noreferrer">
                    <img src={shot.src} alt={shot.caption} loading="lazy" />
                  </a>
                  <figcaption>{shot.caption}</figcaption>
                </figure>
              ))}
            </div>

            <h3>操作手順</h3>
            <ol className={styles.steps}>
              {section.steps.map(step => <li key={step}><Highlight text={step} query={query} /></li>)}
            </ol>

            {section.notes && (
              <div className={styles.notes}>
                <h3>操作のポイント</h3>
                <ul>
                  {section.notes.map(note => <li key={note}><Highlight text={note} query={query} /></li>)}
                </ul>
              </div>
            )}

            <a
              href="#toc"
              onClick={(e) => handleScrollTo(e, 'toc')}
              className={styles.backToTop}
            >
              ▲ 目次へ戻る
            </a>
          </section>
        );
      })}
    </div>
  );
};

export default UsagePage;
