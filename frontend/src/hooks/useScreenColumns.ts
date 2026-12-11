import { useEffect, useState } from 'react';
import inventoryService from '../services/inventoryService';
import { applyColumnSettings, type ScreenColumn } from '../config/columnSettings';

/** 画面の項目をページ項目表示設定から決める。取得できない場合は既定の項目を表示する */
export function useScreenColumns(dataType: string, columns: ScreenColumn[]) {
    const [result, setResult] = useState(() => applyColumnSettings(columns, []));
    useEffect(() => {
        inventoryService.getDisplaySettings(dataType)
            .then(settings => setResult(applyColumnSettings(columns, settings)))
            .catch(() => { /* 既定の項目のまま */ });
    }, [dataType, columns]);
    return result;
}
