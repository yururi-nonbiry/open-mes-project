/**
 * モバイルの入庫処理・完成品出庫・棚番移動の画面で、一覧カードに出す項目の定義。
 * 表示/非表示・並び順・表示名はページ項目表示設定で変更できる。操作ボタンは設定に関わらず表示する。
 * 入庫処理のカードは、右上の予定日を除いて並び順が一番上の項目を左上の見出しにする。
 */
import { registerTermTarget } from '../utils/terms';
import type { ScreenColumn } from './columnSettings';

export const GOODS_RECEIPT_MOBILE_DATA_TYPE = 'goods_receipt_mobile';
export const GOODS_ISSUE_MOBILE_DATA_TYPE = 'goods_issue_mobile';
export const LOCATION_TRANSFER_MOBILE_DATA_TYPE = 'location_transfer_mobile';

export const GOODS_RECEIPT_MOBILE_COLUMNS: ScreenColumn[] = [
    { name: 'product_name', label: '品名', help: '表示する項目のうち並び順が一番上のもの(予定日を除く)を、カードの左上に見出しとして表示します。', plainHeading: true },
    { name: 'expected_arrival', label: '予定日', help: 'カードの右上に表示します。' },
    { name: 'order_number', label: '発注番号', help: '', plainHeading: true },
    { name: 'remaining_quantity', label: '残数量', help: '残数量 / 発注数量の形で表示します。' },
    { name: 'part_number', label: '品番', help: '', defaultHidden: true, plainHeading: true },
    { name: 'supplier', label: '仕入先', help: '仕入先番号です。', defaultHidden: true },
    { name: 'shipment_number', label: '便番号', help: '', defaultHidden: true },
    { name: 'warehouse', label: '入庫倉庫', help: '', defaultHidden: true },
    { name: 'location', label: '入庫棚番', help: '', defaultHidden: true },
    { name: 'purpose', label: '用途', help: '空欄は汎用です。', defaultHidden: true },
];

/** 数量は横並び、出庫予定日はカードの下に出す(並び順はそれぞれのまとまりの中で反映する) */
export const GOODS_ISSUE_MOBILE_QUANTITY_FIELDS = ['quantity', 'shipped_quantity', 'remaining_quantity'];

export const GOODS_ISSUE_MOBILE_COLUMNS: ScreenColumn[] = [
    { name: 'item', label: '品番', help: '' },
    { name: 'warehouse', label: '倉庫', help: '' },
    { name: 'purpose', label: '用途', help: '空欄は汎用です。' },
    { name: 'line', label: '出庫先ライン', help: '', defaultHidden: true },
    { name: 'quantity', label: '予定', help: '数量の欄にまとめて横並びで表示します。' },
    { name: 'shipped_quantity', label: '出庫済', help: '数量の欄にまとめて横並びで表示します。' },
    { name: 'remaining_quantity', label: '残', help: '数量の欄にまとめて横並びで表示します。' },
    { name: 'expected_shipment', label: '出庫予定日', help: '数量の下に表示します。' },
];

export const LOCATION_TRANSFER_MOBILE_COLUMNS: ScreenColumn[] = [
    { name: 'purpose', label: '用途', help: '空欄は汎用です。' },
    { name: 'quantity', label: '数量', help: '在庫の現在数量です。' },
    { name: 'available_quantity', label: '有効数量', help: '', defaultHidden: true },
    { name: 'reserved', label: '引当数量', help: '', defaultHidden: true },
];

// 項目名・説明の「出庫」などを、用語設定の呼び方に置き換える
registerTermTarget(GOODS_RECEIPT_MOBILE_COLUMNS);
registerTermTarget(GOODS_ISSUE_MOBILE_COLUMNS);
registerTermTarget(LOCATION_TRANSFER_MOBILE_COLUMNS);
