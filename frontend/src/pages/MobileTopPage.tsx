import { Link } from 'react-router-dom';
import './MobileTopPage.css';
import { t } from '../utils/terms';
import { useMobileMenu } from '../hooks/useMobileMenu';

const MobileTopPage = () => {
  const menuItems = useMobileMenu();
  return (
    <div className="mobile-top-page-container">
      <h1>現場業務メニュー</h1>
      <p>{t('現場スマートフォンで行う業務を選んでください。')}</p>
      <div className="button-container">
        {menuItems?.map(item => (
          <Link key={item.key} to={item.path} className="action-button">{t(item.homeLabel ?? item.label)}</Link>
        ))}
      </div>
      {menuItems?.length === 0 && <p>表示するメニューがありません。管理者に確認してください。</p>}
    </div>
  );
};

export default MobileTopPage;