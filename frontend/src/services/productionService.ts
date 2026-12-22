import authFetch, { apiRequest, buildQueryString, handleError, toRelativeApiPath } from '../utils/api';
import {
    BomOutdatedPlan,
    BomReloadResult,
    ProductionPlan,
    PaginationData,
    ProductionPlanFilters,
    WorkProgressFilterValues,
    RequiredPart,
    ProgressUpdatePayload,
    UpdateProgressResponse,
    MaterialAllocationPayload,
    AllocateMaterialsResponse,
    WorkProgress,
    PartsSupplySimulationResult,
    PlanMaterial,
    AdditionalIssueItem,
    MaterialAllocation,
    IntermediateRequirement,
    IntermediateDecision,
    PlanAllocationOverview,
    BulkAllocationResult,
    DeadlineAllocationResult,
    MergeCandidateGroup
} from '../types/production';
import { t } from '../utils/terms';

/**
 * フィルターオブジェクトをAPIパラメータに変換します。
 */
const mapFiltersToApiParams = (
    filters: WorkProgressFilterValues, 
    sorting: { field: string, direction: 'asc' | 'desc' }, 
    statusFilters: Set<string>,
    pageSize: number
): ProductionPlanFilters => {
    const apiFilters: ProductionPlanFilters = {
        page_size: pageSize,
        ordering: `${sorting.direction === 'desc' ? '-' : ''}${sorting.field}`,
        plan_name: filters.plan_name,
        product_code: filters.product_code,
        planned_start_datetime_after: filters.planned_start_after,
        planned_start_datetime_before: filters.planned_start_before ? `${filters.planned_start_before}T23:59:59` : undefined,
    };

    if (statusFilters.size > 0) {
        apiFilters.status__in = Array.from(statusFilters).join(',');
    }

    return apiFilters;
};

const productionService = {
    /**
     * 生産計画一覧を取得します（パラメータ変換機能付き）
     */
    getProductionPlansFiltered: async (
        filters: WorkProgressFilterValues,
        sorting: { field: string, direction: 'asc' | 'desc' },
        statusFilters: Set<string>,
        pageSize: number
    ) => {
        const apiParams = mapFiltersToApiParams(filters, sorting, statusFilters, pageSize);
        const queryString = buildQueryString(apiParams);
        const response = await authFetch(`/api/production/plans/${queryString}`);
        await handleError(response, 'Failed to fetch production plans');
        return await response.json() as PaginationData<ProductionPlan>;
    },

    getProductionPlans: async (filters: ProductionPlanFilters = {}) => {
        const queryString = buildQueryString(filters);
        const response = await authFetch(`/api/production/plans/${queryString}`);
        await handleError(response, 'Failed to fetch production plans');
        return await response.json() as PaginationData<ProductionPlan>;
    },

    getProductionPlansByUrl: async (url: string) => {
        // next/previous は絶対URLで返るため、同一オリジンの相対パスにしてから取得する(リバースプロキシ配下対策)
        const response = await authFetch(toRelativeApiPath(url));
        await handleError(response, 'Failed to fetch production plans');
        return await response.json() as PaginationData<ProductionPlan>;
    },

    /** 生産計画の出庫先ライン(ワークセンターコード)を変更します。空文字/nullで未指定に戻します。 */
    updatePlanLine: async (id: string, line: string | null) => {
        const response = await authFetch(`/api/production/plans/${id}/`, {
            method: 'PATCH',
            body: JSON.stringify({ line: line || null }),
        });
        await handleError(response, 'Failed to update production plan line');
        return await response.json() as ProductionPlan;
    },

    updateProgress: async (id: string, payload: ProgressUpdatePayload) => {
        const response = await authFetch(`/api/production/plans/${id}/update-progress/`, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
        await handleError(response, 'Failed to update progress');
        return await response.json() as UpdateProgressResponse;
    },

    getRequiredParts: async (id: string) => {
        const response = await authFetch(`/api/production/plans/${id}/required-parts/`);
        await handleError(response, 'Failed to fetch required parts');
        return await response.json() as RequiredPart[];
    },

    allocateMaterials: async (id: string, allocations: MaterialAllocationPayload['allocations']) => {
        const response = await authFetch(`/api/production/plans/${id}/allocate-materials/`, {
            method: 'POST',
            body: JSON.stringify({ allocations })
        });
        await handleError(response, 'Allocation failed');
        return await response.json() as AllocateMaterialsResponse;
    },

    /** 一覧用: 計画ごとの引当状況(マスターの有無・引当の進み具合・在庫が足りているか) */
    getAllocationOverview: async (ids: string[]) => {
        if (ids.length === 0) return [] as PlanAllocationOverview[];
        const response = await authFetch(`/api/production/plans/allocation-overview/?ids=${ids.map(encodeURIComponent).join(',')}`);
        await handleError(response, '引当状況の取得に失敗しました。');
        return await response.json() as PlanAllocationOverview[];
    },

    /** 指定した計画のうち、同一品番で1つの統合計画にまとめられるグループ */
    getMergeCandidates: async (ids: string[]) => {
        const response = await authFetch(`/api/production/plans/merge-candidates/?ids=${ids.map(encodeURIComponent).join(',')}`);
        await handleError(response, '統合できる計画の取得に失敗しました。');
        return await response.json() as MergeCandidateGroup[];
    },

    /** 指定した計画が統合できない理由(統合の確認が出ない理由を示すため) */
    getMergeBlockers: async (ids: string[]) => {
        const response = await authFetch(`/api/production/plans/merge-blockers/?ids=${ids.map(encodeURIComponent).join(',')}`);
        await handleError(response, '統合できない理由の取得に失敗しました。');
        return await response.json() as { plan_id: string; plan_name: string; reason: string }[];
    },

    /** 統合計画の統合を解除し、元の計画を未着手に戻す */
    unmergePlan: async (id: string) => {
        const response = await authFetch(`/api/production/plans/${id}/unmerge/`, { method: 'POST' });
        await handleError(response, '統合の解除に失敗しました。');
    },

    /** 複数の計画の未引当分をまとめて引き当てる(merge=true なら同一品番の計画を先に統合する) */
    bulkAllocateMaterials: async (planIds: string[], merge = false) => {
        const response = await authFetch('/api/production/plans/bulk-allocate-materials/', {
            method: 'POST',
            body: JSON.stringify({ plan_ids: planIds, merge }),
        });
        await handleError(response, 'まとめ引当に失敗しました。');
        const data = await response.json() as { results: BulkAllocationResult[] };
        return data.results;
    },

    /**
     * 納期の期間内の計画を、納期順に、材料がそろうものだけ引き当てる。
     * dryRun=true なら引当せず、引き当てる内容だけを返す(確認画面用)。
     */
    allocateByDeadline: async (params: {
        dateFrom: string; dateTo: string; merge: boolean; dryRun: boolean;
        /** 一覧の検索条件(指定した条件に合う計画だけが対象) */
        filters?: Record<string, string>;
        /** 引き当てる計画(チェックした計画)。省略すると対象すべて */
        planIds?: string[];
    }) => {
        const response = await authFetch('/api/production/plans/deadline-allocation/', {
            method: 'POST',
            body: JSON.stringify({
                date_from: params.dateFrom, date_to: params.dateTo, merge: params.merge, dry_run: params.dryRun,
                filters: params.filters ?? {}, ...(params.planIds ? { plan_ids: params.planIds } : {}),
            }),
        });
        await handleError(response, '納期順の引当に失敗しました。');
        const data = await response.json() as { results: DeadlineAllocationResult[]; skipped_count: number };
        return { results: data.results, skippedCount: data.skipped_count };
    },

    /** 生産計画の所要部品(部品構成)の一覧 */
    getPlanMaterials: (planId: string) =>
        apiRequest<PlanMaterial[]>(
            `/api/production/plan-materials/?production_plan_id=${encodeURIComponent(planId)}`,
            {},
            t('部品構成の取得に失敗しました。')
        ),

    savePlanMaterial: (material: PlanMaterial) => {
        const url = material.id ? `/api/production/plan-materials/${material.id}/` : '/api/production/plan-materials/';
        return apiRequest<PlanMaterial>(url, {
            method: material.id ? 'PATCH' : 'POST',
            body: JSON.stringify(material),
        }, t('部品構成の保存に失敗しました。'));
    },

    deletePlanMaterial: (id: string) =>
        apiRequest(`/api/production/plan-materials/${id}/`, { method: 'DELETE' }, t('部品構成の削除に失敗しました。')),

    /** 計画の部品構成をBOMマスターから読み込み直す(計画ごとの編集内容は破棄される) */
    resetPlanMaterials: (planId: string) =>
        apiRequest<{ message: string; data: PlanMaterial[] }>(
            `/api/production/plans/${planId}/reset-materials/`,
            { method: 'POST' },
            t('部品構成の初期化に失敗しました。')
        ),

    /** 部品構成がBOMマスターと異なる未着手の計画(管理者専用) */
    getBomDifferences: () =>
        apiRequest<BomOutdatedPlan[]>('/api/production/plans/bom-differences/', {}, t('部品構成の差異の取得に失敗しました。')),

    /** 選んだ未着手の計画の部品構成をまとめて読み込み直す(管理者専用) */
    bulkResetPlanMaterials: (planIds: string[]) =>
        apiRequest<{ results: BomReloadResult[] }>(
            '/api/production/plans/bulk-reset-materials/',
            { method: 'POST', body: JSON.stringify({ plan_ids: planIds }) },
            t('部品構成の読み込み直しに失敗しました。')
        ),

    /** 歩留まり・ロス等の不足分を追加出庫する(引当を経ずに即時出庫) */
    issueAdditionalMaterials: (planId: string, items: AdditionalIssueItem[], remarks: string) =>
        apiRequest<{ message: string; data: MaterialAllocation[] }>(
            `/api/production/plans/${planId}/issue-additional-materials/`,
            { method: 'POST', body: JSON.stringify({ items, remarks }) },
            t('追加出庫に失敗しました。')
        ),

    /** 中間品ごとの手配状況(在庫の見込み・子計画・不足) */
    getIntermediateRequirements: (planId: string) =>
        apiRequest<IntermediateRequirement[]>(
            `/api/production/plans/${planId}/intermediate-requirements/`,
            {},
            '中間品の手配状況の取得に失敗しました。'
        ),

    /** 中間品の手配方法を決める(子計画を立てる / 在庫を使う) */
    arrangeIntermediates: (planId: string, decisions: IntermediateDecision[]) =>
        apiRequest<{
            message: string;
            data: { created_plans: ProductionPlan[]; requirements: IntermediateRequirement[] };
        }>(
            `/api/production/plans/${planId}/arrange-intermediates/`,
            { method: 'POST', body: JSON.stringify({ decisions }) },
            '中間品の手配に失敗しました。'
        ),

    getWorkProgressForPlan: async (planId: string) => {
        const response = await authFetch(`/api/production/work-progress/?production_plan_id=${planId}`);
        await handleError(response, 'Failed to fetch work progress');
        const data = await response.json() as PaginationData<WorkProgress>;
        return data.results;
    },

    getPartsSupplySimulation: async (params: { planIds?: string[]; statuses?: string[] }) => {
        const queryParams: Record<string, string> = {};
        if (params.planIds && params.planIds.length > 0) {
            queryParams.plan_ids = params.planIds.join(',');
        } else if (params.statuses && params.statuses.length > 0) {
            queryParams.status = params.statuses.join(',');
        }
        const queryString = buildQueryString(queryParams);
        const response = await authFetch(`/api/production/parts-supply-simulation/${queryString}`);
        await handleError(response, t('部品供給シミュレーションの取得に失敗しました'));
        return await response.json() as PartsSupplySimulationResult;
    }
};

export default productionService;
export type { ProductionPlan, PaginationData };
