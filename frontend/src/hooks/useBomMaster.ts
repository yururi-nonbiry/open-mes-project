import { useState, useCallback, useEffect, useRef } from 'react';
import bomService, { BomPage, BomSearch } from '../services/bomService';
import { ApiError } from '../utils/api';
import { t } from '../utils/terms';

const EMPTY_PAGE: BomPage = { results: [], count: 0, total_pages: 1, current_page: 1, next: null, previous: null };
export const EMPTY_BOM_SEARCH: BomSearch = { product: '', material: '' };

export const useBomMaster = () => {
    const [data, setData] = useState<BomPage>(EMPTY_PAGE);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    // 適用中の検索条件とページ。入力中の条件は画面側で持つ
    const [query, setQuery] = useState({ page: 1, search: EMPTY_BOM_SEARCH });
    // 後から始めた読み込みより遅れて届いた応答は捨てる
    const latestRequest = useRef(0);

    const fetchItems = useCallback(async () => {
        const requestId = ++latestRequest.current;
        setLoading(true);
        setError(null);
        try {
            const result = await bomService.getBillOfMaterials(query.page, query.search);
            if (requestId !== latestRequest.current) return;
            setData(result);
        } catch (e) {
            if (requestId !== latestRequest.current) return;
            // 最後のページの行が無くなった(削除など)ときは、前のページを読み込む
            if (e instanceof ApiError && e.status === 404 && query.page > 1) {
                setQuery({ ...query, page: query.page - 1 });
                return;
            }
            setData(EMPTY_PAGE);
            setError(`一覧の読み込みに失敗しました: ${(e as Error).message}`);
        }
        setLoading(false);
    }, [query]);

    useEffect(() => {
        fetchItems();
    }, [fetchItems]);

    const search = useCallback((criteria: BomSearch) => {
        setQuery({ page: 1, search: { product: criteria.product.trim(), material: criteria.material.trim() } });
    }, []);

    const changePage = useCallback((page: number) => {
        setQuery(prev => ({ ...prev, page }));
    }, []);

    const deleteItem = useCallback(async (id: string, product: string, material: string) => {
        if (window.confirm(t(`使用部品構成「${product} → ${material}」を本当に削除しますか？`))) {
            try {
                const result = await bomService.deleteBillOfMaterial(id);
                alert(result.message);
                fetchItems();
                return true;
            } catch (err) {
                alert(`削除中にエラーが発生しました: ${(err as Error).message}`);
                return false;
            }
        }
        return false;
    }, [fetchItems]);

    return {
        items: data.results,
        pagination: data,
        isSearching: Boolean(query.search.product || query.search.material),
        loading,
        error,
        fetchItems,
        search,
        changePage,
        deleteItem,
    };
};
