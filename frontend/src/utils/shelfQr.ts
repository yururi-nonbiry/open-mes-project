/**
 * 倉庫棚番QR作成画面(ShelfQrCodeCreation)が発行するQRの中身: {"warehouse":"倉庫","shelf":"棚番"}
 * カメラやバーコードリーダーで読み取った文字列がこの形式なら倉庫と棚番に分解する。
 * この形式でなければ null(通常の文字列として扱う)。
 */
export interface ShelfQr {
    warehouse: string;
    shelf: string;
}

export const parseShelfQr = (text: string): ShelfQr | null => {
    const trimmed = (text || '').trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object') return null;
        const { warehouse, shelf } = parsed as Record<string, unknown>;
        if (typeof shelf !== 'string' || !shelf.trim()) return null;
        return { warehouse: typeof warehouse === 'string' ? warehouse.trim() : '', shelf: shelf.trim() };
    } catch {
        return null;
    }
};

/**
 * フォーム状態に入力値を反映する。棚番QRなら(棚番欄・倉庫欄のどちらに入力されても)棚番欄に棚番、倉庫欄に倉庫を設定し
 * (倉庫が空のQRでは倉庫は変えない)、それ以外は通常どおり指定の欄に値を設定する。
 */
export const applyShelfInput = <T extends object>(
    prev: T,
    field: string,
    value: string,
    locationField: string,
    warehouseField?: string
): T => {
    const isShelfTarget = field === locationField || (warehouseField !== undefined && field === warehouseField);
    const shelf = isShelfTarget ? parseShelfQr(value) : null;
    if (!shelf) return { ...prev, [field]: value };
    const next = { ...prev, [locationField]: shelf.shelf } as Record<string, unknown>;
    if (warehouseField && shelf.warehouse) next[warehouseField] = shelf.warehouse;
    return next as T;
};

/** 入庫先の候補(倉庫は空なら倉庫指定なし) */
export interface LocationCandidate {
    warehouse: string;
    location: string;
}

/** 読み込んだ棚が候補の棚と一致するか(棚番が同じで、どちらかの倉庫が空か倉庫も同じ) */
export const shelfMatches = (scanned: ShelfQr, warehouse: string, location: string): boolean =>
    scanned.shelf === location.trim() && (!scanned.warehouse || !warehouse.trim() || scanned.warehouse === warehouse.trim());

/**
 * 棚QRで入庫先を確認した結果。
 * 品番にデフォルト入庫場所が登録されていれば、読み込んだ棚が登録済みのどれかなら入庫でき、その棚が入庫先になる
 * (どれにも当たらなければ不一致)。登録が無ければ、入力されている倉庫・棚番と照合する。
 */
export const judgeScannedShelf = (
    scanned: ShelfQr,
    entered: LocationCandidate,
    registered: LocationCandidate[]
): { ok: boolean; destination: LocationCandidate } => {
    const toDestination = (fallbackWarehouse: string): LocationCandidate => ({
        warehouse: scanned.warehouse || fallbackWarehouse.trim(),
        location: scanned.shelf,
    });
    if (registered.length > 0) {
        const hit = registered.find(c => shelfMatches(scanned, c.warehouse, c.location));
        return hit ? { ok: true, destination: toDestination(hit.warehouse || entered.warehouse) } : { ok: false, destination: entered };
    }
    return shelfMatches(scanned, entered.warehouse, entered.location)
        ? { ok: true, destination: toDestination(entered.warehouse) }
        : { ok: false, destination: entered };
};
