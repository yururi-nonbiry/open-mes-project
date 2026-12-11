import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { t } from '../../utils/terms';
import { useMobileMenu } from '../../hooks/useMobileMenu';

interface MobileNavPanelProps {
  isOpen: boolean;
  onLinkClick?: () => void;
  onLogout?: () => void;
}

const MobileNavPanel = ({ isOpen, onLinkClick, onLogout }: MobileNavPanelProps) => {
  const menuItems = useMobileMenu();
  const handleLogoutClick = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (onLinkClick) onLinkClick(); // Close menu
    if (onLogout) onLogout();
  };

  return (
    <nav
      id="mobile-navigation-panel"
      className="mobile-navigation-panel"
      aria-hidden={!isOpen}
    >
      <ul>
        <li><Link to="/mobile" onClick={onLinkClick}>ホーム</Link></li>
        {menuItems?.map(item => (
          <li key={item.key}><Link to={item.path} onClick={onLinkClick}>{t(item.label)}</Link></li>
        ))}
        <li>
          <form onSubmit={handleLogoutClick}>
            <button type="submit" className="nav-link-button">ログアウト</button>
          </form>
        </li>
      </ul>
    </nav>
  );
};

export default MobileNavPanel;