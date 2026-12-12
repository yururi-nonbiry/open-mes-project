import type { ApiErrorLike } from '../utils/api';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Spinner } from 'react-bootstrap';
import authFetch, { fetchAllPages, handleError } from '../utils/api';
import { MaterialAllocation } from '../types/production';
import { useWorkCenters } from '../hooks/useWorkCenters';
import { t, registerTermTarget } from '../utils/terms';
import inventoryService from '../services/inventoryService';
import { PICKING_PC_COLUMNS, PICKING_PC_DATA_TYPE } from '../config/pickingColumns';
import { applyColumnSettings } from '../config/columnSettings';
import type { PickingColumn } from '../config/pickingColumns';
import { splitMergedAllocations } from '../utils/splitMergedAllocations';
import DeadlineAllocationModal from './production/DeadlineAllocationModal';

const SPLIT_VIEW_KEY = 'materialAllocation.splitMergedView';

const ALLOC_STATUS_TABS = [
  { value: '', label: 'すべて表示' },
  { value: 'ALLOCATED', label: '引当済（未ピッキング）' },
  { value: 'ISSUED', label: 'ピッキング済' },
  { value: 'RETURNED', label: '返却済' },
];
registerTermTarget(ALLOC_STATUS_TABS);

interface ProductionPlanApi {
  id: string;
  product_code?: string;
  product_name?: string;
  product?: { name?: string };
  plan_name?: string;
}

interface ProductGroup {
  key: string;
  planId: string;
  planName: string;
  productCode: string;
  productName: string;
  /** 計画に含まれる出庫先ラインの表示(複数あれば「、」区切り) */
  line: string;
  /** 計画に含まれる出庫先ライン(未指定は空文字)。ラインでの絞り込みに使う */
  lines: string[];
  totalQuantity: number;
  items: MaterialAllocation[];
  allocatedCount: number;
  issuedCount: number;
  returnedCount: number;
  status: 'COMPLETED' | 'IN_PROGRESS' | 'PENDING';
}

const MaterialAllocationPage: React.FC = () => {
  const [allocations, setAllocations] = useState<MaterialAllocation[]>([]);
  const [itemsMap, setItemsMap] = useState<Record<string, string>>({});
  const [plansMap, setPlansMap] = useState<Record<string, { productCode: string; productName: string; planName: string }>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [deadlineModalOpen, setDeadlineModalOpen] = useState(false);

  // 選択中の完成品キー（'all' または 各ProductGroup.key）
  const [selectedProductKey, setSelectedProductKey] = useState<string>('');

  // 検索・フィルタ
  const [keywordFilter, setKeywordFilter] = useState('');
  const [materialFilter, setMaterialFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [lineFilter, setLineFilter] = useState('');
  // 統合計画の引当を、元の計画ごとに分けて表示する(閲覧専用)
  const [splitView, setSplitView] = useState(() => localStorage.getItem(SPLIT_VIEW_KEY) === '1');
  const changeSplitView = (value: boolean) => {
    setSplitView(value);
    localStorage.setItem(SPLIT_VIEW_KEY, value ? '1' : '0');
    setSelectedProductKey('');
  };
  const workCenters = useWorkCenters();

  // 品番マスター・生産計画マスターを補助的に取得して名称を補完
  useEffect(() => {
    const fetchMasters = async () => {
      try {
        const itemRes = await authFetch('/api/master/items/?page_size=200');
        if (itemRes.ok) {
          // 品番マスターの一覧は {"data": [...]} 形式(ページングしない)
          const itemData = await itemRes.json();
          const map: Record<string, string> = {};
          (itemData.data || itemData.results || []).forEach((it: { code: string; name: string }) => {
            map[it.code] = it.name;
          });
          setItemsMap(map);
        }
      } catch (_e) {
        // オフライン・エラー時は無視
      }

      try {
        const planRes = await authFetch('/api/production/plans/?page_size=100');
        if (planRes.ok) {
          const planData = await planRes.json();
          const pMap: Record<string, { productCode: string; productName: string; planName: string }> = {};
          (planData.results || []).forEach((p: ProductionPlanApi) => {
            pMap[p.id] = {
              productCode: p.product_code || '',
              productName: p.product_name || p.product?.name || '',
              planName: p.plan_name || '',
            };
          });
          setPlansMap(pMap);
        }
      } catch (_e) {
        // オフライン・エラー時は無視
      }
    };

    fetchMasters();
  }, []);

  const fetchAllocations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 順立て（ピッキング）では完成品ごとに紐づく全部品を表示するため、全ページを取得する
      // (1ページ目だけでは、件数が多いと未ピッキングの部品が表示されないため)
      const results = await fetchAllPages<MaterialAllocation>(
        '/api/production/material-allocations/?page_size=500', t('順立て（ピッキング）データの取得に失敗しました。'),
      );
      setAllocations(results);
    } catch (e) {
      setError((e as ApiErrorLike).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAllocations();
  }, [fetchAllocations]);

  // 完成品（製品・生産計画）単位でグループ化
  const hasMerged = useMemo(() => allocations.some((a) => (a.merged_from?.length ?? 0) > 0), [allocations]);
  const viewAllocations = useMemo(
    () => (splitView ? splitMergedAllocations(allocations) : allocations),
    [allocations, splitView],
  );
  const productGroups = useMemo(() => {
    const groupMap = new Map<string, ProductGroup>();

    viewAllocations.forEach((alloc) => {
      const planId = alloc.production_plan || 'UNKNOWN';
      const planInfo = plansMap[planId];
      const planName = alloc.production_plan_name || planInfo?.planName || planId;
      const productCode = alloc.product_code || planInfo?.productCode || (planName.includes('PROD') ? planName.split(' ')[0] : 'PROD');
      const productName = alloc.product_name || planInfo?.productName || itemsMap[productCode] || (productCode ? `${productCode}（製品）` : '完成品');
      const line = alloc.line || '';

      const key = `${productCode}__${planId}`;

      if (!groupMap.has(key)) {
        groupMap.set(key, {
          key,
          planId,
          planName,
          productCode,
          productName,
          line,
          lines: [],
          totalQuantity: 0,
          items: [],
          allocatedCount: 0,
          issuedCount: 0,
          returnedCount: 0,
          status: 'PENDING',
        });
      }

      const group = groupMap.get(key)!;
      group.items.push(alloc);
      if (!group.lines.includes(line)) group.lines.push(line);
      group.totalQuantity += Number(alloc.allocated_quantity || 0);

      if (alloc.status === 'ALLOCATED') group.allocatedCount += 1;
      else if (alloc.status === 'ISSUED') group.issuedCount += 1;
      else if (alloc.status === 'RETURNED') group.returnedCount += 1;
    });

    const groups = Array.from(groupMap.values()).map((g) => {
      let status: 'COMPLETED' | 'IN_PROGRESS' | 'PENDING' = 'PENDING';
      if (g.allocatedCount === 0 && g.issuedCount > 0) {
        status = 'COMPLETED';
      } else if (g.issuedCount > 0 || g.returnedCount > 0) {
        status = 'IN_PROGRESS';
      }
      // 部品ごとに出庫先ラインが違う計画も、先頭の部品のラインだけで代表しない
      const named = g.lines.filter(Boolean);
      return { ...g, status, line: named.join('、') };
    });

    // 未ピッキングがあるグループを優先的に先頭に
    groups.sort((a, b) => {
      if (a.allocatedCount > 0 && b.allocatedCount === 0) return -1;
      if (a.allocatedCount === 0 && b.allocatedCount > 0) return 1;
      return a.planName.localeCompare(b.planName);
    });

    return groups;
  }, [viewAllocations, plansMap, itemsMap]);

  // 初期ロード時、未選択なら最初の未ピッキング完成品を自動選択
  useEffect(() => {
    if (!selectedProductKey && productGroups.length > 0) {
      const firstPending = productGroups.find((g) => g.allocatedCount > 0) || productGroups[0];
      setSelectedProductKey(firstPending.key);
    }
  }, [productGroups, selectedProductKey]);

  // 完成品カードの絞り込み
  const filteredGroups = useMemo(() => {
    return productGroups.filter((g) => {
      if (keywordFilter) {
        const kw = keywordFilter.toLowerCase();
        const matches =
          g.productCode.toLowerCase().includes(kw) ||
          g.productName.toLowerCase().includes(kw) ||
          g.planName.toLowerCase().includes(kw) ||
          g.line.toLowerCase().includes(kw);
        if (!matches) return false;
      }
      if (lineFilter && lineFilter !== 'none' && !g.lines.includes(lineFilter)) {
        return false;
      }
      if (lineFilter === 'none' && !g.lines.includes('')) {
        return false;
      }
      return true;
    });
  }, [productGroups, keywordFilter, lineFilter]);

  // 現在選択されているグループ
  // 絞り込みで隠れた完成品の選択は残さない(見えない計画の部品を一括ピッキングしないように)
  const currentGroup = useMemo(() => {
    if (selectedProductKey === 'all') return null;
    return filteredGroups.find((g) => g.key === selectedProductKey) || null;
  }, [filteredGroups, selectedProductKey]);

  // 表示対象の部品レコード
  const displayedAllocations = useMemo(() => {
    // 「すべて表示」でも、キーワード・ラインの絞り込みに合う完成品の部品だけを対象にする
    const list: MaterialAllocation[] =
      selectedProductKey === 'all' || !currentGroup ? filteredGroups.flatMap((g) => g.items) : currentGroup.items;

    return list.filter((alloc) => {
      if (statusFilter && alloc.status !== statusFilter) return false;
      if (materialFilter) {
        const mf = materialFilter.toLowerCase();
        const matName = alloc.material_name || itemsMap[alloc.material_code] || '';
        const matches = alloc.material_code.toLowerCase().includes(mf) || matName.toLowerCase().includes(mf);
        if (!matches) return false;
      }
      return true;
    });
  }, [selectedProductKey, currentGroup, filteredGroups, statusFilter, materialFilter, itemsMap]);

  // ステータス更新（個別）
  const handleUpdateStatus = async (id: string, newStatus: string) => {
    const label = newStatus === 'ISSUED' ? t('ピッキング済') : newStatus === 'RETURNED' ? '返却済' : '引当済';
    if (!window.confirm(`ステータスを「${label}」に変更しますか？`)) {
      return;
    }
    try {
      const response = await authFetch(`/api/production/material-allocations/${id}/change-status/`, {
        method: 'POST',
        body: JSON.stringify({ status: newStatus }),
      });
      await handleError(response, 'ステータスの更新に失敗しました。');
      fetchAllocations();
    } catch (e) {
      alert((e as ApiErrorLike).message);
    }
  };

  // 選択中完成品の未ピッキング部品を一括ピッキング
  const handleBatchPickAll = async () => {
    if (!currentGroup || splitView) return;
    const targetItems = currentGroup.items.filter((item) => item.status === 'ALLOCATED');
    if (targetItems.length === 0) {
      alert(t('未ピッキング（引当済）の部品はありません。'));
      return;
    }

    if (
      !window.confirm(
        t(`【${currentGroup.productCode} ${currentGroup.productName}】の未ピッキング部品（${targetItems.length}件）を一括ピッキングしますか？`)
      )
    ) {
      return;
    }

    setBatchLoading(true);
    let successCount = 0;
    const failures: string[] = [];
    try {
      for (const item of targetItems) {
        const response = await authFetch(`/api/production/material-allocations/${item.id}/change-status/`, {
          method: 'POST',
          body: JSON.stringify({ status: 'ISSUED' }),
        });
        if (response.ok) {
          successCount++;
        } else {
          let reason = `HTTP ${response.status}`;
          try { reason = (await response.json()).error || reason; } catch { /* 本文なし */ }
          failures.push(`${item.material_code}: ${reason}`);
        }
      }
      await fetchAllocations();
      alert(failures.length === 0
        ? t(`${successCount} 件の部品をピッキング済みに更新しました！`)
        : t(`${successCount} 件をピッキング済みに更新しました。${failures.length} 件は失敗しました。\n${failures.join('\n')}`));
    } catch (e) {
      alert(`一括ピッキング中にエラーが発生しました: ${(e as ApiErrorLike).message}`);
    } finally {
      setBatchLoading(false);
    }
  };

  // 出庫先ライン変更
  const handleLineChange = async (id: string, line: string) => {
    try {
      const response = await authFetch(`/api/production/material-allocations/${id}/`, {
        method: 'PATCH',
        body: JSON.stringify({ line: line || null }),
      });
      await handleError(response, t('出庫先ラインの変更に失敗しました。'));
      fetchAllocations();
    } catch (e) {
      alert((e as ApiErrorLike).message);
    }
  };

  // 引当解除（削除）
  const handleDelete = async (id: string) => {
    if (!window.confirm('この引当を削除（引当解除）しますか？ 在庫の引当数が解除されます。')) {
      return;
    }
    try {
      const response = await authFetch(`/api/production/material-allocations/${id}/`, {
        method: 'DELETE',
      });
      await handleError(response, '引当の削除に失敗しました。');
      fetchAllocations();
    } catch (e) {
      alert((e as ApiErrorLike).message);
    }
  };

  // 列の表示/非表示・並び順・表示名は、ページ項目表示設定(picking_pc)で変更できる。
  // 設定が無い(取得できない)場合は既定の列をすべて表示する。
  const [columnSettings, setColumnSettings] = useState<(PickingColumn & { title: string })[]>(
    PICKING_PC_COLUMNS.map(c => ({ ...c, title: c.label }))
  );
  useEffect(() => {
    inventoryService.getDisplaySettings(PICKING_PC_DATA_TYPE)
      .then(settings => setColumnSettings(applyColumnSettings(PICKING_PC_COLUMNS, settings)))
      .catch(() => { /* 設定を取得できなくても既定の列で表示する */ });
  }, []);
  // 完成品(計画)の列は「すべて」を選んだときだけ表示する
  const columns = columnSettings.filter(c => c.name !== 'product_plan' || selectedProductKey === 'all');
  const colCount = columns.length + 1; // 操作列を加える

  const getStatusBadge = (status: string, display: string) => {
    switch (status) {
      case 'ALLOCATED':
        return <span className="receipt-status-badge status-pending">{display || '引当済'}</span>;
      case 'ISSUED':
        return <span className="receipt-status-badge status-completed">{display || t('ピッキング済')}</span>;
      case 'RETURNED':
        return <span className="receipt-status-badge status-canceled">{display || '返却済'}</span>;
      default:
        return <span className="receipt-status-badge">{display || status}</span>;
    }
  };

  return (
    <div className="goods-receipt-page material-allocation-page">
      <DeadlineAllocationModal
        isOpen={deadlineModalOpen}
        onClose={() => setDeadlineModalOpen(false)}
        onAllocated={fetchAllocations}
      />
      {/* ステップ1：完成品選択エリア */}
      <div className="product-selector-card mb-4">
        <div className="product-selector-header">
          <div className="d-flex align-items-center gap-2">
            <span className="section-step-badge">ステップ 1</span>
            <h2 className="section-heading mb-0">{t('ピッキング対象の完成品（製品）を選択')}</h2>
            <span className="badge bg-light text-dark border ms-2">全 {productGroups.length} 品目</span>
          </div>
          <div className="product-selector-search d-flex gap-2">
            <input
              type="text"
              className="form-control form-control-sm"
              placeholder="完成品コード・品名・計画名で絞り込み..."
              value={keywordFilter}
              onChange={(e) => setKeywordFilter(e.target.value)}
              style={{ width: '260px' }}
            />
            <select
              className="form-select form-select-sm"
              value={lineFilter}
              onChange={(e) => setLineFilter(e.target.value)}
              style={{ width: '140px' }}
            >
              <option value="">ライン: すべて</option>
              <option value="none">未指定</option>
              {workCenters.map((w) => (
                <option key={w.code} value={w.code}>
                  {w.code}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-primary btn-sm fw-bold text-nowrap" onClick={() => setDeadlineModalOpen(true)}>
              納期順に自動引当
            </button>
          </div>
        </div>

        {loading ? (
          <div className="text-center py-4">
            <Spinner animation="border" variant="primary" size="sm" className="me-2" />
            <span className="text-muted">完成品と引当データを読み込んでいます...</span>
          </div>
        ) : error ? (
          <div className="alert alert-danger my-3">{error}</div>
        ) : filteredGroups.length === 0 ? (
          <div className="text-center py-4 text-muted">
            {t('条件に一致する完成品データがありません。生産計画画面で「部品引当」を実行してください。')}
          </div>
        ) : (
          <div className="product-cards-grid mt-3">
            {/* 全体表示カード */}
            <div
              className={`product-select-card all-items-card ${selectedProductKey === 'all' ? 'is-selected' : ''}`}
              onClick={() => setSelectedProductKey('all')}
              role="button"
              tabIndex={0}
            >
              <div className="product-card-top">
                <span className="product-card-icon">📂</span>
                <span className="product-card-code">全件表示</span>
                <span className="ms-auto badge bg-secondary-subtle text-secondary">横断確認</span>
              </div>
              <div className="product-card-name">{t('すべての完成品の部品')}</div>
              <div className="product-card-plan">{t('全体の引当・ピッキング状況を確認')}</div>
              <div className="product-card-footer">
                <span className="small text-muted">{t('総部品:')} {allocations.length} 点</span>
              </div>
            </div>

            {/* 各完成品カード */}
            {filteredGroups.map((grp) => {
              const isSelected = selectedProductKey === grp.key;
              const hasPending = grp.allocatedCount > 0;
              const pickProgress = grp.items.length > 0 ? Math.round((grp.issuedCount / grp.items.length) * 100) : 0;

              return (
                <div
                  key={grp.key}
                  className={`product-select-card ${isSelected ? 'is-selected' : ''} ${hasPending ? 'has-pending' : 'is-completed'}`}
                  onClick={() => setSelectedProductKey(grp.key)}
                  role="button"
                  tabIndex={0}
                >
                  <div className="product-card-top">
                    <span className="product-card-icon">📦</span>
                    <span className="product-card-code">{grp.productCode}</span>
                    {hasPending ? (
                      <span className="badge bg-warning text-dark ms-auto">
                        未済 {grp.allocatedCount}点
                      </span>
                    ) : grp.issuedCount > 0 ? (
                      <span className="badge bg-success ms-auto">
                        ✓ 完了
                      </span>
                    ) : (
                      <span className="badge bg-secondary ms-auto">
                        全て返却済
                      </span>
                    )}
                  </div>
                  <div className="product-card-name" title={grp.productName}>
                    {grp.productName}
                  </div>
                  <div className="product-card-plan text-truncate" title={grp.planName}>
                    計画: <span className="fw-medium text-dark">{grp.planName}</span>
                    {grp.line && <span className="ms-1 badge bg-light text-secondary border">{grp.line}</span>}
                  </div>

                  {/* 進捗プログレスバー */}
                  <div className="product-card-progress mt-2">
                    <div className="progress" style={{ height: '5px' }}>
                      <div
                        className={`progress-bar ${hasPending ? 'bg-primary' : 'bg-success'}`}
                        role="progressbar"
                        style={{ width: `${pickProgress}%` }}
                        aria-valuenow={pickProgress}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      ></div>
                    </div>
                    <div className="d-flex justify-content-between small text-muted mt-1">
                      <span>{t('ピッキング済:')} {grp.issuedCount}/{grp.items.length} 点</span>
                      <span>{pickProgress}%</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ステップ2：選択した完成品の部品ピッキングエリア */}
      <div className="goods-receipt-table-card material-picking-table-card">
        {/* 現在選択中の完成品ヘッダーバー */}
        <div className="current-product-banner">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-3">
            <div>
              <div className="d-flex align-items-center gap-2 mb-1">
                <span className="section-step-badge">ステップ 2</span>
                <h3 className="current-product-title mb-0">
                  {currentGroup ? (
                    <>
                      <span className="badge bg-primary me-2">{currentGroup.productCode}</span>
                      {currentGroup.productName}
                    </>
                  ) : (
                    t('すべての完成品の部品（全件横断）')
                  )}
                </h3>
              </div>
              {currentGroup && (
                <div className="current-product-meta text-muted small">
                  対象計画: <strong>{currentGroup.planName}</strong>
                  {currentGroup.line && <span className="ms-2">{t('出庫先ライン: ')}<strong>{currentGroup.line}</strong></span>}
                  <span className="ms-3">
                    {t('部品総点数:')} <strong>{currentGroup.items.length}</strong>{t(' 点（未ピッキング: ')}<strong className="text-danger">{currentGroup.allocatedCount}</strong> 点）
                  </span>
                </div>
              )}
            </div>

            <div className="d-flex align-items-center gap-2">
              {currentGroup && !splitView && currentGroup.allocatedCount > 0 && (
                <button
                  type="button"
                  className="btn btn-primary btn-sm fw-bold px-3 shadow-sm d-flex align-items-center gap-1"
                  onClick={handleBatchPickAll}
                  disabled={batchLoading}
                >
                  {batchLoading ? (
                    <>
                      <Spinner animation="border" size="sm" />
                      <span>処理中...</span>
                    </>
                  ) : (
                    <>
                      <span>{t('⚡ 未ピッキング部品を一括ピッキング')}</span>
                      <span className="badge bg-white text-primary ms-1">{currentGroup.allocatedCount}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* フィルタパネル */}
        <div className="goods-receipt-filter-panel border-top pt-3">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <div className="receipt-status-tabs" role="tablist">
              {ALLOC_STATUS_TABS.map((tab) => (
                <button
                  key={tab.value || 'all'}
                  type="button"
                  className={`receipt-status-tab ${statusFilter === tab.value ? 'active' : ''}`}
                  onClick={() => setStatusFilter(tab.value)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="d-flex align-items-center gap-2 ms-auto">
              {hasMerged && (
                <div className="btn-group btn-group-sm" role="group" aria-label="統合計画の表示切り替え">
                  <button
                    type="button"
                    className={`btn ${splitView ? 'btn-outline-secondary' : 'btn-secondary'}`}
                    onClick={() => changeSplitView(false)}
                  >
                    統合して表示
                  </button>
                  <button
                    type="button"
                    className={`btn ${splitView ? 'btn-secondary' : 'btn-outline-secondary'}`}
                    onClick={() => changeSplitView(true)}
                  >
                    元の計画ごとに表示
                  </button>
                </div>
              )}
              <input
                type="text"
                className="form-control form-control-sm"
                placeholder={t('部品コード・部品名で検索...')}
                value={materialFilter}
                onChange={(e) => setMaterialFilter(e.target.value)}
                style={{ width: '220px' }}
              />
              <span className="receipt-result-count">
                対象：<strong>{displayedAllocations.length}</strong> 件
              </span>
            </div>
          </div>
        </div>

        {splitView && hasMerged && (
          <div className="alert alert-info py-2 small mb-0 rounded-0">
            統合計画の引当を、納期の早い元の計画から所要数量まで順に割り当てて表示しています（閲覧専用）。ピッキング・返却・引当解除は「統合して表示」で行ってください。
          </div>
        )}

        {/* テーブル */}
        <div className="table-responsive mb-0">
          <table className="table table-hover align-middle goods-receipt-table mb-0">
            <thead>
              <tr>
                {columns.map(col => (
                  <th key={col.name} className={col.align === 'end' ? 'text-end' : undefined}>
                    {col.name === 'material' || col.name === 'line' ? t(col.title) : col.title}
                  </th>
                ))}
                <th className="text-center sticky-action-col" style={{ width: '140px' }}>{t('ピッキング操作')}</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={colCount} className="text-center py-5">
                    <Spinner animation="border" variant="primary" size="sm" className="me-2" />
                    <span className="text-muted">{t('部品データを読み込んでいます...')}</span>
                  </td>
                </tr>
              ) : displayedAllocations.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="text-center py-5 text-muted">
                    {currentGroup
                      ? t('この完成品に該当する部品データがありません。')
                      : t('条件に一致する部品データがありません。')}
                  </td>
                </tr>
              ) : (
                displayedAllocations.map((alloc) => {
                  const matName = alloc.material_name || itemsMap[alloc.material_code] || '—';
                  const isAllocated = alloc.status === 'ALLOCATED';
                  const isIssued = alloc.status === 'ISSUED';

                  return (
                    <tr key={alloc.id} className={isAllocated ? 'table-warning-subtle' : ''}>
                      {columns.map(col => {
                        switch (col.name) {
                          case 'material': return (
                          <td key={col.name}>
                            <div className="fw-bold text-dark font-monospace">{alloc.material_code}</div>
                            <div className="small text-secondary text-truncate" title={matName}>
                              {matName}
                            </div>
                          </td>
                          );
                          case 'product_plan': return (
                          <td key={col.name}>
                            <div className="fw-semibold text-dark">
                              {alloc.product_code ? `[${alloc.product_code}] ` : ''}
                              {alloc.production_plan_name || '—'}
                            </div>
                            <small className="text-muted font-monospace">{alloc.production_plan}</small>
                          </td>
                          );
                          case 'line': return (
                          <td key={col.name}>
                            {isAllocated && !alloc.split_of ? (
                              <select
                                className="form-select form-select-sm"
                                value={alloc.line || ''}
                                onChange={(e) => handleLineChange(alloc.id, e.target.value)}
                              >
                                <option value="">未指定</option>
                                {workCenters.map((w) => (
                                  <option key={w.code} value={w.code}>
                                    {w.code}{w.name ? `（${w.name}）` : ''}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              alloc.line || <span className="text-muted">未指定</span>
                            )}
                          </td>
                          );
                          case 'warehouse': return (
                          <td key={col.name}>
                            <span className="badge bg-light text-dark border">
                              {alloc.warehouse || '標準倉庫'}
                            </span>
                          </td>
                          );
                          case 'allocated_quantity': return (
                          <td key={col.name} className="text-end">
                            <span className="receipt-remaining-qty has-remaining fw-bold">
                              {alloc.allocated_quantity}
                            </span>
                          </td>
                          );
                          case 'allocation_datetime': return (
                          <td key={col.name} className="small text-muted">
                            {alloc.allocation_datetime
                              ? new Date(alloc.allocation_datetime).toLocaleString('ja-JP', {
                                  month: '2-digit',
                                  day: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '—'}
                          </td>
                          );
                          case 'status': return (
                          <td key={col.name}>
                            {getStatusBadge(alloc.status, alloc.status_display)}
                            {alloc.allocation_type === 'ADDITIONAL' && (
                              <span className="badge bg-danger-subtle text-danger-emphasis ms-1">
                                {alloc.allocation_type_display || t('追加ピッキング')}
                              </span>
                            )}
                          </td>
                          );
                          case 'remarks': return (
                          <td key={col.name} className="small text-muted">{alloc.remarks || '—'}</td>
                          );
                          case 'purpose': return (
                          <td key={col.name}>{alloc.purpose || '汎用'}</td>
                          );
                          default: return null;
                        }
                      })}

                      <td className="text-center text-nowrap sticky-action-col">
                        {alloc.split_of && <span className="small text-muted">閲覧のみ</span>}
                        {!alloc.split_of && isAllocated && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary fw-bold px-3 me-1"
                            onClick={() => handleUpdateStatus(alloc.id, 'ISSUED')}
                          >
                            {t('ピッキング')}
                          </button>
                        )}
                        {!alloc.split_of && isIssued && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-secondary fw-bold me-1"
                            onClick={() => handleUpdateStatus(alloc.id, 'RETURNED')}
                          >
                            返却
                          </button>
                        )}
                        {!alloc.split_of && isAllocated && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-danger fw-bold"
                            onClick={() => handleDelete(alloc.id)}
                            title="引当解除"
                          >
                            解除
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default MaterialAllocationPage;
