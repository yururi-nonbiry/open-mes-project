import { useEffect, useState } from 'react';
import mobileMenuService from '../services/mobileMenuService';
import { MOBILE_MENU_ITEMS, type MobileMenuItem } from '../config/mobileMenu';

/** 表示するメニュー項目を設定の順で返す。取得するまでは null(非表示の項目が一瞬出ないようにする) */
export function useMobileMenu(): MobileMenuItem[] | null {
    const [items, setItems] = useState<MobileMenuItem[] | null>(null);
    useEffect(() => {
        mobileMenuService.get().then(settings => setItems(
            settings.filter(s => s.visible).flatMap(s => MOBILE_MENU_ITEMS.find(i => i.key === s.key) ?? []),
        ));
    }, []);
    return items;
}
