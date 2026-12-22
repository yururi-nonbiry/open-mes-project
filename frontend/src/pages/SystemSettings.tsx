import { Link } from 'react-router-dom';
import { NavIconName } from '../config/navigationConfig';
import { NavIcon } from '../components/NavIcon';
import { registerTermTarget } from '../utils/terms';

interface SettingMenuItem {
  path: string;
  title: string;
  tag: string;
  description: string;
  icon: NavIconName;
}

const SETTING_ITEMS: SettingMenuItem[] = [
  {
    path: '/system/feature-settings',
    title: '有効機能設定',
    tag: '業務フロー表示',
    description: '生産ナビ 全体業務フロー（フロー①〜③）の表示・グレーアウト・非表示を設定します。',
    icon: 'settings',
  },
  {
    path: '/system/csv-mappings',
    title: 'CSVマッピング設定',
    tag: 'CSV取込ルール',
    description: 'CSV一括取込時の列名・フィールド対応や初期値を設定します。',
    icon: 'upload',
  },
  {
    path: '/system/model-display-settings',
    title: 'モデル項目表示設定',
    tag: 'データ項目設定',
    description: '入庫・在庫・計画などの各データモデルで表示・検索する項目を設定します。',
    icon: 'settings',
  },
  {
    path: '/system/page-display-settings',
    title: 'ページ項目表示設定',
    tag: '画面列設定',
    description: '各業務画面の一覧テーブルに表示する列や並び順を設定します。',
    icon: 'inquiry',
  },
  {
    path: '/system/mobile-display-settings',
    title: 'モバイル画面表示設定',
    tag: 'スマホ画面',
    description: 'スマホ画面のメニューの表示・順番と、各画面に出す項目を設定します。',
    icon: 'settings',
  },
  {
    path: '/system/qr-code-actions',
    title: 'QRコードアクション設定',
    tag: 'QR読取動作',
    description: 'QRコードを読み取った際の検索・画面遷移ルールを設定します。',
    icon: 'qr-action',
  },
  {
    path: '/system/order-deletion',
    title: '入出庫予定の削除',
    tag: '管理者専用',
    description: '入庫予定・出庫予定を削除します。誤操作防止のため、一般の入出庫画面には削除操作がありません。',
    icon: 'settings',
  },
  {
    path: '/system/bom-resync',
    title: '部品構成の一括読み込み直し',
    tag: 'BOM反映',
    description: 'BOMマスターの変更を、未着手の生産計画の部品構成へまとめて反映します。',
    icon: 'settings',
  },
];

registerTermTarget(SETTING_ITEMS);

const SystemSettings = () => {
  return (
    <div className="goods-receipt-page">
      <div className="system-settings-grid">
        {SETTING_ITEMS.map((item, idx) => (
          <Link key={item.path} to={item.path} className="system-setting-card">
            <div className="step-card-header">
              <div className="step-card-badges">
                <span className="step-number-badge">
                  {['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'][idx] || `(${idx + 1})`}
                </span>
                <span className="step-tag-label">{item.tag}</span>
              </div>
              <span className="step-card-chevron" aria-hidden="true">
                ›
              </span>
            </div>
            <div className="step-card-main">
              <span className="step-card-icon">
                <NavIcon name={item.icon} size={19} />
              </span>
              <span className="step-card-title">{item.title}</span>
            </div>
            <span className="step-card-desc">{item.description}</span>
          </Link>
        ))}
      </div>
    </div>
  );
};

export default SystemSettings;