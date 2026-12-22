export interface ProductionPlan {
    id: string;
    plan_name: string;
    product_code: string;
    planned_quantity: number;
    planned_start_datetime: string;
    planned_end_datetime: string;
    actual_start_datetime: string | null;
    actual_end_datetime: string | null;
    status: string;
    status_display?: string;
    actual_quantity?: number;
    good_quantity?: number;
    defective_quantity?: number;
    remarks?: string;
    /** 使う在庫の用途コード。この用途の在庫を先に、足りなければ汎用の在庫を使う(空は汎用のみ)。 */
    purpose?: string | null;
    /** 部品の出庫先ライン(ワークセンターコード)。引当時の既定値(空は未指定)。 */
    line?: string | null;
    /** 完成品の入庫倉庫。完了済みは計上した倉庫、未完了は完了報告での初期値(品番マスタのデフォルト入庫倉庫など)。 */
    finished_goods_warehouse?: string;
    /** 完成品の入庫棚番(空は棚番なし)。完了済み・未完了の意味は finished_goods_warehouse と同じ。 */
    finished_goods_location?: string;
    production_plan?: string;
    /** 中間品の子計画の場合、その中間品を使う親の生産計画 */
    parent_plan?: string | null;
    parent_plan_name?: string | null;
    child_plan_count?: number;
    /** 統合済みの計画の、まとめ先の統合計画 */
    merged_into?: string | null;
    merged_into_name?: string | null;
    /** 統合計画のとき、統合元の計画の数 */
    merged_plan_count?: number;
    /** 在庫で足りるが、子計画を立てるか在庫を使うかが未決定の中間品の数 */
    pending_intermediate_count?: number;
    /** 中間品の子計画を作らず、材料まで展開した所要部品で引当・進捗を行う計画か */
    expand_intermediates?: boolean;
    /** 製品のBOMマスター(構成マスター)が登録されているか */
    has_bom?: boolean;
    created_at?: string;
    updated_at?: string;
}

export interface PaginationData<T> {
    count: number;
    next: string | null;
    previous: string | null;
    results: T[];
}

export interface ProductionPlanFilters {
    plan_name?: string;
    product_code?: string;
    planned_start_datetime_after?: string;
    planned_start_datetime_before?: string;
    status__in?: string;
    page_size?: number;
    ordering?: string;
}

/** 進捗管理画面の絞り込み条件(画面入力値) */
export interface WorkProgressFilterValues {
    plan_name: string;
    product_code: string;
    planned_start_after: string;
    planned_start_before: string;
}

export interface RequiredPartWarehouse {
    warehouse: string;
    /** この倉庫の引当可能数 */
    available_quantity: number;
}

/** 生産計画の所要部品と引当状況(plans/{id}/required-parts/) */
export interface RequiredPart {
    part_code: string;
    part_name: string;
    unit: string;
    /** 製品1個あたり所要数量(小数3桁の文字列) */
    quantity_per_unit: string;
    /** 計画全体の所要数量 */
    required_quantity: number;
    /** 所要量に対して引当済みの数量 */
    already_allocated_quantity: number;
    /** 所要量とは別に追加出庫した数量(歩留まり・ロス等) */
    additional_issued_quantity: number;
    /** 全倉庫の引当可能数の合計 */
    inventory_quantity: number;
    /** 引当可能な在庫がある倉庫(引当可能数の多い順)。倉庫は引当時に選ぶ */
    warehouses: RequiredPartWarehouse[];
}

/** 生産計画ごとの所要部品(計画作成時にBOMマスターからコピーされ、計画ごとに編集できる) */
export interface PlanMaterial {
    id?: string;
    production_plan: string;
    material_code: string;
    material_name?: string;
    material_unit?: string;
    quantity_per_unit: string | number;
    required_quantity?: number;
    material_item_type?: string;
    supply_method?: SupplyMethod;
    supply_method_display?: string;
    remarks?: string | null;
}

/** 中間品の手配方法('' は未決定) */
export type SupplyMethod = '' | 'STOCK' | 'CHILD_PLAN';

export interface IntermediateChildPlan {
    id: string;
    plan_name: string;
    planned_quantity: number;
    planned_start_datetime: string;
    planned_end_datetime: string;
    status: string;
    status_display: string;
}

/** 生産計画の中間品ごとの手配状況(plans/{id}/intermediate-requirements/) */
export interface IntermediateRequirement {
    material_code: string;
    material_name: string;
    unit: string | null;
    required_quantity: number;
    allocated_quantity: number;
    /** この計画の子計画(未着手・進行中)で作る数量 */
    child_planned_quantity: number;
    /** 計画開始時点で使える見込み数(未引当の在庫 + 開始までの他の生産予定 - 先に始まる計画の未引当の所要数) */
    projected_available_quantity: number;
    /** 引当・子計画でまだ賄えていない数量 */
    uncovered_quantity: number;
    /** 見込みを使っても足りない数量 */
    shortage_quantity: number;
    supply_method: SupplyMethod;
    supply_method_display: string;
    /** SHORTAGE: 不足 / DECISION_REQUIRED: 子計画か在庫かを選ぶ / COVERED: 手配済み */
    status: 'SHORTAGE' | 'DECISION_REQUIRED' | 'COVERED';
    child_plans: IntermediateChildPlan[];
}

export interface IntermediateDecision {
    material_code: string;
    method: 'CHILD_PLAN' | 'STOCK';
    quantity?: number;
}

export interface AdditionalIssueItem {
    part_number: string;
    warehouse: string;
    quantity: number;
}

export interface MaterialAllocationPayload {
    allocations: {
        part_number: string;
        warehouse: string;
        quantity_to_allocate: number;
        /** 出庫先ライン。省略すると生産計画のラインを引き継ぐ。 */
        line?: string;
    }[];
}

export interface ProgressUpdatePayload {
    status: string;
    good_quantity?: number;
    actual_quantity?: number;
    defective_quantity?: number;
    /** 完成品の入庫倉庫・棚番。初めて完了にするときだけ指定できる(省略時は品番マスタのデフォルト等)。 */
    warehouse?: string;
    location?: string;
    remarks?: string;
}

export interface UpdateProgressResponse {
    message: string;
    plan_id: string;
    new_status: string;
}

/** 引当結果の明細行 */
export interface AllocationSummaryItem {
    part_number: string;
    allocated_quantity: number | string;
    status: string;
}

export interface AllocateMaterialsResponse {
    message: string;
    production_plan_id: string;
    allocations_summary: AllocationSummaryItem[];
}

export const AVAILABLE_STATUSES = [
    { key: 'PENDING', label: '未着手', btnClass: 'btn-secondary', btnOutlineClass: 'btn-outline-secondary', default_selected: true },
    { key: 'IN_PROGRESS', label: '進行中', btnClass: 'btn-info', btnOutlineClass: 'btn-outline-info', default_selected: true },
    { key: 'COMPLETED', label: '完了', btnClass: 'btn-success', btnOutlineClass: 'btn-outline-success', default_selected: false },
    { key: 'ON_HOLD', label: '保留', btnClass: 'btn-warning', btnOutlineClass: 'btn-outline-warning', default_selected: true },
    { key: 'CANCELLED', label: '中止', btnClass: 'btn-danger', btnOutlineClass: 'btn-outline-danger', default_selected: false }
];

export const getDefaultSelectedStatuses = () => {
    return new Set(AVAILABLE_STATUSES.filter(s => s.default_selected).map(s => s.key));
};

export interface WorkProgress {
    id: string;
    production_plan: string;
    process_step: string;
    status: string;
    status_display?: string;
    quantity_completed: number;
    actual_reported_quantity: number | null;
    defective_reported_quantity: number | null;
    start_datetime: string | null;
    end_datetime: string | null;
}

export interface MergedFromPlan {
    id: string;
    plan_name: string;
    planned_quantity: number | string;
    planned_end_datetime: string;
    required_quantity: number | string;
}

export interface MaterialAllocation {
    id: string;
    production_plan: string;
    production_plan_name: string;
    product_code?: string;
    product_name?: string;
    material_code: string;
    material_name?: string;
    allocated_quantity: number;
    allocation_datetime: string;
    status: 'ALLOCATED' | 'ISSUED' | 'RETURNED';
    status_display: string;
    /** NORMAL: 所要量に対する引当 / ADDITIONAL: 歩留まり・ロス等の追加出庫 */
    allocation_type?: 'NORMAL' | 'ADDITIONAL';
    allocation_type_display?: string;
    /** 統合計画への引当のとき、統合元の計画(納期順)と、この部品の所要数量。 */
    merged_from?: MergedFromPlan[];
    /** 元の計画ごとの表示用に、統合計画の引当を按分した行(閲覧専用)。元の引当のIDを持つ。 */
    split_of?: string;
    remarks: string | null;
    warehouse?: string;
    /** 使用用途(用途コード)。 */
    purpose?: string | null;
    /** 出庫先ライン(ワークセンターコード)。空は未指定。 */
    line?: string | null;
}

export interface LimitingPart {
    part_code: string;
    part_name: string;
    warehouse: string | null;
    shortage_quantity: number;
}

export interface PartsSupplySimulationPlanResult {
    plan_id: string;
    plan_name: string;
    product_code: string | null;
    planned_start_datetime: string;
    planned_quantity: number;
    status: string;
    feasible: boolean;
    limiting_parts: LimitingPart[];
}

export interface PartsSupplySimulationPartResult {
    part_code: string;
    part_name: string;
    warehouse: string | null;
    available_quantity: number;
    total_required_quantity: number;
    shortage_quantity: number;
    shortage_plan_id: string | null;
    shortage_plan_name: string | null;
    shortage_date: string | null;
    lead_time_days: number;
    order_by_date: string | null;
    order_overdue: boolean;
    /** 入荷見込みに数えた生産予定(中間品の生産計画)の合計数量 */
    incoming_quantity: number;
    incoming_plans: IncomingPlan[];
}

/** 部品供給シミュレーションで入荷見込みに数えた生産計画 */
export interface IncomingPlan {
    plan_id: string;
    plan_name: string;
    quantity: number;
    planned_end_datetime: string;
    /** 生産する計画自身がシミュレーション内で部品不足 */
    at_risk: boolean;
}

export interface PartsSupplySimulationResult {
    plans: PartsSupplySimulationPlanResult[];
    parts: PartsSupplySimulationPartResult[];
}


/** 一覧に表示する、生産計画ごとの引当状況 */
export type PlanAllocationState = 'NO_MASTER' | 'NO_PARTS' | 'ALLOCATED' | 'READY' | 'SHORTAGE';

export interface PlanAllocationOverview {
    plan_id: string;
    state: PlanAllocationState;
    has_bom: boolean;
    part_count: number;
    allocated_part_count: number;
    shortage_part_count: number;
    shortage_parts: string[];
}

/** まとめ引当の計画ごとの結果 */
export interface BulkAllocationResult {
    plan_id: string;
    plan_name: string;
    status: 'success' | 'partial' | 'skipped' | 'error';
    message: string;
    allocated_count: number;
    /** 統合計画に対する結果のとき、統合元の計画名(納期順) */
    merged_from?: string[];
}

/** 納期順の引当の、計画ごとの結果(確認画面では実行した場合の見込み) */
export interface DeadlineAllocationResult extends BulkAllocationResult {
    product_code: string;
    product_name: string;
    planned_quantity: number;
    planned_end_datetime: string;
    /** チェックして引き当てるときのキー(統合する場合は統合元の計画) */
    source_plan_ids: string[];
}

/** 同一品番で1つの統合計画にまとめられる計画のグループ */
export interface MergeCandidateGroup {
    product_code: string;
    product_name: string;
    /** 用途コード(空は汎用)。同じ品番でも用途が違えば別のグループになる */
    purpose?: string | null;
    total_quantity: number;
    earliest_end_datetime: string;
    plans: { id: string; plan_name: string; planned_quantity: number; planned_end_datetime: string }[];
}

/** 所要部品とBOMマスターの差。current が null なら追加、expected が null なら削除 */
export interface BomDifference {
    material_code: string;
    material_name: string;
    current: number | null;
    expected: number | null;
}

export interface BomOutdatedPlan {
    id: string;
    plan_name: string;
    product_code: string;
    planned_quantity: number;
    planned_start_datetime: string | null;
    parent_plan_name: string | null;
    differences: BomDifference[];
    /** 読み込み直せない理由。読み込み直せる場合は null */
    blocker: string | null;
}

export interface BomReloadResult {
    id: string;
    plan_name: string;
    success: boolean;
    message: string;
}
