import authFetch, { apiRequest } from '../utils/api';

/**
 * スマホの入庫画面で「入庫実行」を押した後の処理。
 * none: そのまま入庫 / strict: 棚QRを読み込み、倉庫・棚番が一致したときだけ入庫 /
 * warn: 棚QRを読み込み、一致しなければ警告(確認してそのまま入庫もできる)
 */
export type ReceiptLocationCheckMode = 'none' | 'strict' | 'warn';

export const RECEIPT_LOCATION_CHECK_MODES: { value: ReceiptLocationCheckMode; label: string; description: string }[] = [
    {
        value: 'none',
        label: 'そのまま入庫する',
        description: '入庫実行を押したら、入力されている倉庫・棚番でそのまま入庫します。',
    },
    {
        value: 'strict',
        label: 'QRを読み込み、入力と同じ倉庫・棚番なら入庫する',
        description: '入庫実行を押すと棚のQRの読み込みを求めます。入力されている倉庫・棚番と一致したときだけ入庫し、違うときは入庫できません。',
    },
    {
        value: 'warn',
        label: 'QRを読み込み、違う倉庫・棚番なら警告する(そのまま入庫もできる)',
        description: '入庫実行を押すと棚のQRの読み込みを求めます。入力と違う倉庫・棚番のときは警告を表示し、確認したうえでそのまま入庫することもできます。',
    },
];

const receiptLocationCheckService = {
    /** 設定の取得。失敗した場合は従来の動き(そのまま入庫)にする。 */
    get: async (): Promise<ReceiptLocationCheckMode> => {
        try {
            const response = await authFetch('/api/base/receipt-location-check/');
            if (!response.ok) return 'none';
            return (await response.json() as { mode: ReceiptLocationCheckMode }).mode;
        } catch (_err) {
            return 'none';
        }
    },

    /** 設定の更新(管理者のみ)。失敗時は ApiError を送出する。 */
    update: (mode: ReceiptLocationCheckMode) =>
        apiRequest<{ mode: ReceiptLocationCheckMode }>(
            '/api/base/receipt-location-check/',
            { method: 'PUT', body: JSON.stringify({ mode }) },
            '設定の保存に失敗しました。'
        ),
};

export default receiptLocationCheckService;
