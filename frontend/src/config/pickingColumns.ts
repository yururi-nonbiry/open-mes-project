import { registerTermTarget } from '../utils/terms';
import type { ScreenColumn } from './columnSettings';
/**
 * 順立て・ピッキング画面の列定義(PC画面とモバイル画面)。
 * どちらもモデルの一覧ではないため、列はここで定義し、表示/非表示・並び順・表示名だけを
 * モデル項目表示設定(PC: picking_pc / モバイル: picking_mobile)で変更できるようにする。
 * ピッキング・返却・解除などの操作は設定に関わらず常に表示する。
 */
export const PICKING_PC_DATA_TYPE = 'picking_pc';
export const PICKING_MOBILE_DATA_TYPE = 'picking_mobile';

export type PickingColumn = ScreenColumn;

export const PICKING_PC_COLUMNS: PickingColumn[] = [
    { name: 'material', label: '部品コード・部品名', help: '部品の品番と名称です。' },
    { name: 'product_plan', label: '完成品（計画）', help: '「すべての完成品」を選んだときだけ表示されます。' },
    { name: 'line', label: '出庫先ライン', help: '未ピッキングの間は、ここでラインを変更できます。' },
    { name: 'purpose', label: '用途', help: '使う在庫の用途です(空欄は汎用)。' },
    { name: 'warehouse', label: '保管倉庫', help: '' },
    { name: 'allocated_quantity', label: '引当数量', help: '', align: 'end' },
    { name: 'allocation_datetime', label: '引当日時', help: '' },
    { name: 'status', label: '状態', help: '追加ピッキングの印も一緒に表示されます。' },
    { name: 'remarks', label: '備考', help: '' },
];
// 列名・説明の「部品」「ピッキング」「出庫」を、用語設定の呼び方に置き換える
registerTermTarget(PICKING_PC_COLUMNS);

/** モバイルのカードの見出しに使う項目。表示ONのうち並び順が一番上のものが左上の見出しになり、残りはその下に出す */
export const PICKING_MOBILE_HEADING_FIELDS = ['header_product', 'header_product_code', 'header_product_name', 'header_plan'];

const HEADING_HELP = 'カードの見出し用の項目です。見出し用の項目のうち並び順が一番上のものを左上に表示します。';

export const PICKING_MOBILE_COLUMNS: PickingColumn[] = [
    { name: 'header_product', label: '完成品コード・品名', help: HEADING_HELP, plainHeading: true },
    { name: 'header_product_code', label: '完成品コード', help: HEADING_HELP, plainHeading: true, defaultHidden: true },
    { name: 'header_product_name', label: '完成品名', help: HEADING_HELP, plainHeading: true, defaultHidden: true },
    { name: 'header_plan', label: '計画名・ライン', help: HEADING_HELP, plainHeading: true },
    { name: 'material_code', label: '部品コード', help: '追加ピッキングの印も一緒に表示されます。' },
    { name: 'material_name', label: '部品名', help: '' },
    { name: 'purpose', label: '用途', help: '使う在庫の用途です(空欄は汎用)。' },
    { name: 'warehouse', label: '倉庫', help: '' },
    { name: 'allocated_quantity', label: '引当数量', help: '', align: 'end' },
    { name: 'status', label: '状態', help: '' },
];
// 列名・説明の「部品」「ピッキング」「出庫」を、用語設定の呼び方に置き換える
registerTermTarget(PICKING_MOBILE_COLUMNS);
