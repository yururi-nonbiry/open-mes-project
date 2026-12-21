import authFetch, { type DataEnvelope, type MessageResponse, apiRequest, handleError, toApiError, ApiError } from '../utils/api';
import { WarehouseLocationMap } from './warehouseLocationService';
import { t } from '../utils/terms';
import { applyShelfInput } from '../utils/shelfQr';

export interface InventoryItem {
    id: string | number;
    part_number: string;
    part_name?: string;
    warehouse: string;
    location: string;
    /** 用途コード。null は汎用。 */
    purpose?: string | null;
    quantity: number;
    reserved: number;
    available_quantity: number;
    last_updated?: string;
    is_active: boolean;
    is_allocatable: boolean;
    [key: string]: string | number | boolean | undefined | null;
}

/** 入庫実績(入庫1回分) */
export interface ReceiptRecord {
    id: string;
    purchase_order: string;
    received_quantity: number;
    received_date: string;
    warehouse?: string | null;
    location?: string | null;
    purpose?: string | null;
    operator_username?: string | null;
}

export interface SalesOrder {
    id: string;
    order_number: string;
    item: string | null;
    quantity: number;
    shipped_quantity: number;
    reserved_quantity: number;
    remaining_quantity: number;
    order_date: string;
    /** システムへ投入した日時 (自動設定) */
    created_at?: string;
    expected_shipment: string | null;
    warehouse: string | null;
    /** 使う在庫の用途コード(空は汎用のみ) */
    purpose?: string | null;
    /** 出庫先ライン(ワークセンターコード)。空は未指定。 */
    line?: string | null;
    status: string;
    status_display: string;
    is_internal: boolean;
}

export interface AdminPurchaseOrder {
    id: string;
    order_number: string | null;
    item: string | null;
    part_number: string | null;
    product_name: string | null;
    quantity: number | null;
    received_quantity: number;
    expected_arrival: string | null;
    warehouse: string | null;
    status: string;
}

export interface PaginatedResponse<T> {
    count: number;
    total_pages: number;
    current_page: number;
    page_size: number;
    results: T[];
}

export interface IssueResult {
    ok: boolean;
    message: string;
}

/** 出庫数量の入力チェック。問題があればエラーメッセージ、なければ null を返す。 */
export const validateIssueQuantity = (input: string, remainingQuantity: number): string | null => {
    const quantity = parseInt(input, 10);
    if (isNaN(quantity) || quantity <= 0) return t('出庫数量は1以上の正の整数である必要があります。');
    if (quantity > remainingQuantity) return t('出庫数量が残数量を超えています。');
    return null;
};

export interface DisplaySetting {
    model_field_name: string;
    display_name: string;
    verbose_name: string;
    display_order: number;
    is_list_display: boolean;
    is_search_field: boolean;
    search_order: number;
}

export interface ItemName {
    code: string;
    name: string;
}

/** 在庫の調整・移動APIに送るペイロード(数量・棚番・理由など) */
export type InventoryPayload = Record<string, string | number | boolean | null | undefined>;

export interface FeatureOptions {
    /** 入庫時、デフォルト入庫棚番が未登録なら登録するか確認する */
    confirm_register_default_location: boolean;
    /** 生産計画の部品引当時、同一品番の計画を統合計画にまとめるか確認する */
    merge_plans_on_allocation: boolean;
}

/**
 * 同じ棚に用途の違う同一品番が混在する操作は、サーバーが警告(code: mixed_purpose)を返す。
 * 確認ダイアログで了承された場合のみ confirm_mixed_purpose: true を付けて再送する。
 */
const withMixedPurposeConfirm = async <T>(
    send: (extra: { confirm_mixed_purpose?: boolean }) => Promise<T>
): Promise<T> => {
    try {
        return await send({});
    } catch (err) {
        if (err instanceof ApiError && err.code === 'mixed_purpose') {
            if (window.confirm(`【注意】${err.message}`)) {
                return await send({ confirm_mixed_purpose: true });
            }
            throw new ApiError('用途の異なる在庫との混在が確認されたため、処理を中止しました。', 409, null, 'mixed_purpose_canceled');
        }
        throw err;
    }
};

/** 入庫の倉庫・棚番の初期値を決めるのに使う発注の項目 */
type ReceiptDestinationSource = {
    warehouse?: string | null;
    location?: string | null;
    item_default_warehouse?: string | null;
    item_default_location?: string | null;
    item_default_locations?: { warehouse: string; location: string }[] | null;
};

const inventoryService = {
    getInventories: async (params: URLSearchParams) => {
        const response = await authFetch(`/api/inventory/inventories/?${params.toString()}`);
        await handleError(response, 'Failed to fetch inventories');
        return await response.json() as PaginatedResponse<InventoryItem> & { next: string | null; previous: string | null };
    },

    getDisplaySettings: async (dataType: string) => {
        const response = await authFetch(`/api/base/model-display-settings/?data_type=${dataType}`);
        await handleError(response, 'Failed to fetch display settings');
        return await response.json() as DisplaySetting[];
    },

    getItemNames: async (codes: string[]) => {
        const response = await authFetch(`/api/master/items/?code__in=${codes.join(',')}`);
        await handleError(response, 'Failed to fetch item names');
        const data = await response.json();
        return (data.results || data.data || data || []) as ItemName[];
    },

    updateInventory: (id: string | number, payload: InventoryPayload) => withMixedPurposeConfirm(extra => {
        // quantity/location の変更は在庫移動履歴(StockMovement)の記録を伴うため、
        // 専用の /adjust/ アクション経由で行う（直接のPATCHはquantity/reservedを受け付けない）。
        return apiRequest<MessageResponse>(
            `/api/inventory/inventories/${id}/adjust/`,
            { method: 'POST', body: JSON.stringify({ ...payload, ...extra }) },
            'Failed to update inventory'
        );
    }),

    /** 在庫の用途変更。purpose が空文字なら汎用への切り替え。 */
    changeInventoryPurpose: (id: string | number, payload: { quantity: number; purpose: string; reason?: string }) =>
        withMixedPurposeConfirm(extra => apiRequest<{ message: string }>(
            `/api/inventory/inventories/${id}/change-purpose/`,
            { method: 'POST', body: JSON.stringify({ ...payload, ...extra }) },
            '用途の変更に失敗しました。'
        )),

    moveInventory: (id: string | number, payload: InventoryPayload) =>
        withMixedPurposeConfirm(extra => apiRequest<MessageResponse>(
            `/api/inventory/inventories/${id}/move/`,
            { method: 'POST', body: JSON.stringify({ ...payload, ...extra }) },
            'Failed to move inventory'
        )),

    /**
     * 出庫画面向けの受注一覧。部品引当用の内部受注(INT-)は出庫APIの対象外のため常に除外する。
     */
    getIssuableSalesOrders: async (
        { page = 1, pageSize, q, status, expectedFrom, expectedTo, line, groupByLine }: { page?: number; pageSize?: number; q?: string; status?: string; expectedFrom?: string; expectedTo?: string; line?: string; groupByLine?: boolean } = {}
    ) => {
        const params = new URLSearchParams({ page: String(page), exclude_internal: 'true' });
        if (pageSize) params.append('page_size', String(pageSize));
        if (q) params.append('search_q', q);
        if (status) params.append('search_status', status);
        if (expectedFrom) params.append('search_expected_shipment_from', expectedFrom);
        if (expectedTo) params.append('search_expected_shipment_to', expectedTo);
        // 出庫先ラインでの絞り込み("none" はライン未指定)
        if (line) params.append('search_line', line);
        // ラインごとにまとめて表示する(ライン順に並べて返す)
        if (groupByLine) params.append('group_by_line', 'true');
        const response = await authFetch(`/api/inventory/sales-orders/?${params.toString()}`);
        await handleError(response, 'データの読み込みに失敗しました。');
        return await response.json() as PaginatedResponse<SalesOrder>;
    },

    /** 発注の入庫。失敗時は ApiError を送出する。 */
    receivePurchaseOrder: (payload: {
        purchase_order_id: string | number;
        received_quantity: number;
        warehouse: string;
        location: string;
        /** 用途コード。空文字は汎用。省略すると発注の用途を引き継ぐ。 */
        purpose?: string;
        /** true なら、品番のデフォルト入庫棚番が未登録のときに入庫した棚番を登録する。 */
        register_default_location?: boolean;
    }) =>
        withMixedPurposeConfirm(extra => apiRequest<{ message: string; order_number: string; default_location_registered?: boolean }>(
            '/api/inventory/purchase-orders/process-receipt/',
            { method: 'POST', body: JSON.stringify({ ...payload, ...extra }) },
            '入庫処理に失敗しました。'
        )),

    /** 発注に紐づく入庫実績の一覧(新しい順)。 */
    getReceiptsForOrder: async (purchaseOrderId: string): Promise<ReceiptRecord[]> => {
        const response = await authFetch(`/api/inventory/receipts/?purchase_order=${encodeURIComponent(purchaseOrderId)}`);
        await handleError(response, '入庫実績の取得に失敗しました。');
        const data = await response.json();
        return (data.results ?? data) as ReceiptRecord[];
    },

    /** 入庫実績の数量を修正する。失敗時は ApiError を送出する。 */
    adjustReceiptQuantity: (receiptId: string, receivedQuantity: number) =>
        apiRequest<{ message: string; order_number: string }>(
            `/api/inventory/receipts/${receiptId}/adjust-quantity/`,
            { method: 'POST', body: JSON.stringify({ received_quantity: receivedQuantity }) },
            '入庫数量の修正に失敗しました。'
        ),

    /** 入庫を取り消す(在庫を戻し、入庫実績を削除する)。失敗時は ApiError を送出する。 */
    cancelReceipt: (receiptId: string) =>
        apiRequest<{ message: string; order_number: string }>(
            `/api/inventory/receipts/${receiptId}/cancel/`,
            { method: 'POST' },
            '入庫の取り消しに失敗しました。'
        ),

    /** 機能のON/OFF設定。取得に失敗した場合は確認しない(false)側に倒す。 */
    getFeatureOptions: async (): Promise<FeatureOptions> => {
        try {
            const response = await authFetch('/api/base/feature-options/');
            if (!response.ok) return { confirm_register_default_location: false, merge_plans_on_allocation: false };
            return await response.json() as FeatureOptions;
        } catch (_err) {
            return { confirm_register_default_location: false, merge_plans_on_allocation: false };
        }
    },

    /** 機能のON/OFF設定の更新(管理者のみ)。失敗時は ApiError を送出する。 */
    updateFeatureOptions: (payload: Partial<FeatureOptions>) =>
        apiRequest<FeatureOptions>(
            '/api/base/feature-options/',
            { method: 'PUT', body: JSON.stringify(payload) },
            '設定の保存に失敗しました。'
        ),

    /** デフォルト入庫棚番の登録確認が必要か(棚番入力あり・品番のデフォルト未登録・機能設定ON)を返す。 */
    shouldConfirmRegisterDefaultLocation: async (
        order: { item_default_location?: string | null; item_default_locations?: unknown[] | null },
        location: string
    ): Promise<boolean> => {
        // item_default_location: null=品番なし、''=未登録、それ以外=登録済み(追加の入庫場所だけ登録済みの場合も登録済み扱い)
        if (!location || order.item_default_location !== '' || (order.item_default_locations?.length ?? 0) > 0) return false;
        const options = await inventoryService.getFeatureOptions();
        return !!options.confirm_register_default_location;
    },

    /**
     * 入庫画面の倉庫・棚番の初期値を 発注 → 品番マスタのデフォルト の順で決める(サーバー側の補完と同じ規則)。
     * 品番マスタのデフォルト棚番は、倉庫が品番マスタのデフォルト倉庫と同じ(または未登録)の場合だけ使う。
     */
    getReceiptDestinationDefaults: (order: ReceiptDestinationSource): { warehouse: string; location: string } => {
        const warehouse = order.warehouse || order.item_default_warehouse || '';
        return { warehouse, location: inventoryService.getReceiptDefaultLocation(order, warehouse) };
    },

    /**
     * 指定した倉庫へ入庫する場合の棚番の初期値。発注の棚番は発注の倉庫と同じ(または発注に倉庫が無い)場合だけ、
     * 品番マスタのデフォルト棚番はデフォルト倉庫と同じ(または未登録)場合だけ使う(別倉庫の棚番を当てはめない)。
     */
    getReceiptDefaultLocation: (order: ReceiptDestinationSource, warehouse: string): string => {
        const orderLocation = !order.warehouse || order.warehouse === warehouse ? order.location || '' : '';
        if (orderLocation) return orderLocation;
        // 登録済みの入庫場所を主から順に見て、この倉庫に使える最初の棚番を使う(倉庫の登録が無い場所はどの倉庫でも使える)
        return inventoryService.getReceiptLocationCandidates(order)
            .find(c => !c.warehouse || c.warehouse === warehouse)?.location || '';
    },

    /**
     * 入庫先の候補(品番マスタのデフォルト入庫場所の主+追加)。
     * 入庫フォームの即選択・マップの複数表示・棚QRの確認に使う。
     */
    getReceiptLocationCandidates: (order: ReceiptDestinationSource): { warehouse: string; location: string }[] => {
        const list = order.item_default_locations
            ?? (order.item_default_location ? [{ warehouse: order.item_default_warehouse || '', location: order.item_default_location }] : []);
        return list.map(c => ({ warehouse: c.warehouse || '', location: c.location }));
    },


    /**
     * 入庫フォームの入力変更。棚番QRは倉庫と棚番に振り分け、倉庫を手で変えたときは、
     * 棚番が前の倉庫の初期値のままなら新しい倉庫の初期値に置き換える(前の倉庫の棚番で入庫しないように)。
     */
    applyReceiptFormChange: <T extends { warehouse: string; location: string }>(
        prev: T, name: string, value: string, order: ReceiptDestinationSource | null
    ): T => {
        const next = applyShelfInput(prev, name, value, 'location', 'warehouse');
        if (order && name === 'warehouse' && next.location === prev.location && next.warehouse !== prev.warehouse
            && prev.location === inventoryService.getReceiptDefaultLocation(order, prev.warehouse.trim())) {
            return { ...next, location: inventoryService.getReceiptDefaultLocation(order, next.warehouse.trim()) };
        }
        return next;
    },

    /** 入庫予定の納品日・納品数の更新(記録のみで在庫には反映しない)。失敗時は ApiError を送出する。 */
    updatePurchaseOrderDelivery: (
        purchaseOrderId: string | number,
        payload: { delivery_date: string | null; delivered_quantity: number | null }
    ) =>
        apiRequest<{ id: string; order_number: string }>(
            `/api/inventory/purchase-orders/${purchaseOrderId}/`,
            { method: 'PATCH', body: JSON.stringify(payload) },
            '納品情報の更新に失敗しました。'
        ),

    /** 管理者画面向けの入庫予定一覧(全ステータス)。 */
    getPurchaseOrdersForAdmin: async (
        { page = 1, pageSize = 20, q, status }: { page?: number; pageSize?: number; q?: string; status?: string } = {}
    ) => {
        const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
        if (q) params.append('search_q', q);
        if (status) params.append('search_status', status);
        const response = await authFetch(`/api/inventory/purchase-orders/?${params.toString()}`);
        await handleError(response, 'データの読み込みに失敗しました。');
        return await response.json() as PaginatedResponse<AdminPurchaseOrder>;
    },

    /** 管理者画面向けの出庫予定一覧(全ステータス。内部受注は削除不可のため除外)。 */
    getSalesOrdersForAdmin: async (
        { page = 1, pageSize = 20, q, status }: { page?: number; pageSize?: number; q?: string; status?: string } = {}
    ) => {
        const params = new URLSearchParams({ page: String(page), page_size: String(pageSize), exclude_internal: 'true' });
        if (q) params.append('search_q', q);
        if (status) params.append('search_status', status);
        const response = await authFetch(`/api/inventory/sales-orders/?${params.toString()}`);
        await handleError(response, 'データの読み込みに失敗しました。');
        return await response.json() as PaginatedResponse<SalesOrder>;
    },

    /** 入庫予定の削除(管理者のみ)。入庫実績がある場合はサーバーが拒否する。 */
    deletePurchaseOrder: (id: string | number) =>
        apiRequest(`/api/inventory/purchase-orders/${id}/`, { method: 'DELETE' }, '入庫予定の削除に失敗しました。'),

    /** 出庫予定の削除(管理者のみ)。引当は在庫側へ解放される。 */
    deleteSalesOrder: (id: string | number) =>
        apiRequest(`/api/inventory/sales-orders/${id}/`, { method: 'DELETE' }, t('出庫予定の削除に失敗しました。')),

    /** 受注の出庫。失敗時は例外を送出せず ok=false とサーバーのメッセージで返す。 */
    issueSalesOrder: async (orderId: string, quantityToShip: number): Promise<IssueResult> => {
        const response = await authFetch('/api/inventory/sales-orders/issue/', {
            method: 'POST',
            body: JSON.stringify({ order_id: orderId, quantity_to_ship: quantityToShip }),
        });
        if (!response.ok) {
            const error = await toApiError(response, t('出庫処理中にエラーが発生しました。'));
            return { ok: false, message: error.message };
        }
        const data = await response.json();
        return { ok: true, message: data.message || t('出庫処理が正常に完了しました。') };
    },

    getSalesOrderLocationMap: async (orderId: string | number) => {
        const data = await apiRequest<DataEnvelope>(
            `/api/inventory/sales-orders/${orderId}/location-map/`,
            {},
            'ロケーションマップの取得に失敗しました。'
        );
        return data.data as WarehouseLocationMap;
    }
};

export default inventoryService;
