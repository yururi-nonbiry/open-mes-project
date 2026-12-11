import authFetch, { apiRequest } from '../utils/api';
import { DEFAULT_MOBILE_MENU, type MobileMenuSetting } from '../config/mobileMenu';

const URL = '/api/base/mobile-menu/';

const mobileMenuService = {
    /** メニュー設定の取得。失敗した場合はすべて表示する。 */
    get: async (): Promise<MobileMenuSetting[]> => {
        try {
            const response = await authFetch(URL);
            if (!response.ok) return DEFAULT_MOBILE_MENU;
            return (await response.json() as { items: MobileMenuSetting[] }).items ?? DEFAULT_MOBILE_MENU;
        } catch (_err) {
            return DEFAULT_MOBILE_MENU;
        }
    },

    /** メニュー設定の更新(管理者のみ)。失敗時は ApiError を送出する。 */
    update: (items: MobileMenuSetting[]) =>
        apiRequest<{ items: MobileMenuSetting[] }>(
            URL,
            { method: 'PUT', body: JSON.stringify({ items }) },
            'メニュー設定の保存に失敗しました。'
        ),
};

export default mobileMenuService;
