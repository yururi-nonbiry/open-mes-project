import authFetch, { apiRequest } from '../utils/api';

/**
 * 生産計画で中間品の子計画(小計画)を作るか。
 * create: 作る / expand: 作らず材料まで展開して完成品の計画で引当・進捗を行う / per_plan: 計画ごとに選ぶ
 */
export type ChildPlanMode = 'create' | 'expand' | 'per_plan';

export const CHILD_PLAN_MODES: { value: ChildPlanMode; label: string; description: string }[] = [
    {
        value: 'create',
        label: '小計画を作る',
        description: '中間品が不足するとき、中間品ごとの小計画(子計画)を作ります。中間品の在庫を引き当て、小計画ごとに作業進捗を管理します。',
    },
    {
        value: 'expand',
        label: '小計画を作らない',
        description: '中間品を材料まで展開して、完成品の計画の所要部品にします。材料の引当・ピッキングと作業進捗を、完成品の計画だけで行います。',
    },
    {
        value: 'per_plan',
        label: '計画ごとに選択する',
        description: '計画ごとに「中間品を展開する」かを指定します(指定のない計画は小計画を作ります)。',
    },
];

const childPlanModeService = {
    /** 設定の取得。失敗した場合は従来の動き(小計画を作る)にする。 */
    get: async (): Promise<ChildPlanMode> => {
        try {
            const response = await authFetch('/api/base/child-plan-mode/');
            if (!response.ok) return 'create';
            return (await response.json() as { mode: ChildPlanMode }).mode;
        } catch (_err) {
            return 'create';
        }
    },

    /** 設定の更新(管理者のみ)。失敗時は ApiError を送出する。 */
    update: (mode: ChildPlanMode) =>
        apiRequest<{ mode: ChildPlanMode; converted_plan_count?: number }>(
            '/api/base/child-plan-mode/',
            { method: 'PUT', body: JSON.stringify({ mode }) },
            '設定の保存に失敗しました。'
        ),
};

export default childPlanModeService;
