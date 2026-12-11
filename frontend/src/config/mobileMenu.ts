/** スマホ画面のメニュー項目(ホームとメニューパネルで共通)。表示と並び順は管理者が設定する */
export type MobileMenuKey = 'goods_receipt' | 'picking' | 'goods_issue' | 'location_transfer';

export interface MobileMenuItem {
    key: MobileMenuKey;
    path: string;
    /** メニューパネルの名称 */
    label: string;
    /** ホームのボタンの名称(パネルと違う場合だけ指定する) */
    homeLabel?: string;
}

export const MOBILE_MENU_ITEMS: MobileMenuItem[] = [
    { key: 'goods_receipt', path: '/mobile/goods-receipt', label: '入庫処理' },
    { key: 'picking', path: '/mobile/picking', label: '順立て・ピッキング' },
    { key: 'goods_issue', path: '/mobile/goods-issue', label: '完成品出庫', homeLabel: '完成品の出庫' },
    { key: 'location_transfer', path: '/mobile/location-transfer', label: '棚番移動' },
];

export interface MobileMenuSetting {
    key: MobileMenuKey;
    visible: boolean;
}

export const DEFAULT_MOBILE_MENU: MobileMenuSetting[] = MOBILE_MENU_ITEMS.map(i => ({ key: i.key, visible: true }));
