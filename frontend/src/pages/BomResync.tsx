import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import productionService from '../services/productionService';
import type { ApiErrorLike } from '../utils/api';
import type { BomDifference, BomOutdatedPlan, BomReloadResult } from '../types/production';
import { t } from '../utils/terms';

const formatDateTime = (value: string | null) =>
    value ? new Date(value).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '-';

const describe = ({ current, expected }: BomDifference) => {
    if (current === null) return `追加（${expected}）`;
    if (expected === null) return `削除（${current}）`;
    return `${current} → ${expected}`;
};

/** 管理者専用: BOMマスターと所要部品が異なる未着手の生産計画を、選んでまとめて読み込み直す画面。 */
const BomResync: React.FC = () => {
    const [plans, setPlans] = useState<BomOutdatedPlan[]>([]);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [results, setResults] = useState<BomReloadResult[]>([]);
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setSelected(new Set());
        try {
            setPlans(await productionService.getBomDifferences());
            setError(null);
        } catch (e) {
            setPlans([]);
            setError((e as ApiErrorLike).message || 'データの読み込みに失敗しました。');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const selectable = plans.filter(p => !p.blocker);
    const allSelected = selectable.length > 0 && selectable.every(p => selected.has(p.id));

    const toggle = (id: string) =>
        setSelected(prev => {
            const next = new Set(prev);
            if (!next.delete(id)) next.add(id);
            return next;
        });

    const toggleAll = () => setSelected(allSelected ? new Set() : new Set(selectable.map(p => p.id)));

    const handleReload = async () => {
        const message = t(`${selected.size}件の生産計画の部品構成をBOMマスターから読み込み直します。\n計画ごとに編集した内容は失われ、未着手の子計画は作成・減数・中止されることがあります。よろしいですか？`);
        if (!window.confirm(message)) return;
        setRunning(true);
        setResults([]);
        setError(null);
        try {
            const data = await productionService.bulkResetPlanMaterials([...selected]);
            setResults(data.results);
            await load();
        } catch (e) {
            setError((e as ApiErrorLike).message || t('部品構成の読み込み直しに失敗しました。'));
        } finally {
            setRunning(false);
        }
    };

    const failed = results.filter(r => !r.success);

    return (
        <div className="goods-receipt-page">
            <p className="small text-muted">
                {t('部品構成がBOMマスターと異なる、未着手の生産計画を表示します。差異には、BOMマスターの変更のほか、計画ごとに編集した内容も含まれます。')}
            </p>

            {error && <Alert variant="danger" className="py-2 small">{error}</Alert>}
            {results.length > 0 && (
                <Alert variant={failed.length ? 'warning' : 'success'} className="py-2 small">
                    {results.length - failed.length}件を読み込み直しました。
                    {failed.map(r => <div key={r.id}>{r.plan_name}: {r.message}</div>)}
                </Alert>
            )}

            <div className="d-flex align-items-center gap-2 mb-2">
                <Button size="sm" className="fw-bold" disabled={selected.size === 0 || loading || running} onClick={handleReload}>
                    {running && <Spinner animation="border" size="sm" className="me-1" />}
                    {running ? '読み込み直しています…' : `選択した計画を読み込み直す（${selected.size}件）`}
                </Button>
                <Button size="sm" variant="outline-secondary" disabled={loading || running} onClick={load}>再表示</Button>
            </div>

            <div className="goods-receipt-table-card">
                <div className="table-responsive mb-0">
                    <table className="table table-hover align-middle goods-receipt-table mb-0">
                        <thead>
                            <tr>
                                <th style={{ width: '40px' }}>
                                    <Form.Check aria-label="すべて選択" checked={allSelected} disabled={selectable.length === 0 || running} onChange={toggleAll} />
                                </th>
                                <th>生産計画</th><th>製品コード</th><th>計画数量</th><th>開始予定</th>
                                <th>差異（1個あたり所要数量）</th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading ? (
                                <tr><td colSpan={6} className="text-center py-4"><Spinner animation="border" size="sm" /></td></tr>
                            ) : plans.length === 0 ? (
                                <tr><td colSpan={6} className="text-center py-4 text-muted">{error ? '-' : 'BOMマスターと異なる未着手の生産計画はありません。'}</td></tr>
                            ) : plans.map(plan => (
                                <tr key={plan.id}>
                                    <td>
                                        <Form.Check
                                            aria-label={`${plan.plan_name} を選択`}
                                            checked={selected.has(plan.id)}
                                            disabled={!!plan.blocker || running}
                                            onChange={() => toggle(plan.id)}
                                        />
                                    </td>
                                    <td>
                                        <div className="fw-bold">{plan.plan_name}</div>
                                        {plan.parent_plan_name && <div className="small text-muted">親計画: {plan.parent_plan_name}</div>}
                                        {plan.blocker && <div className="small text-danger">対象外: {plan.blocker}</div>}
                                    </td>
                                    <td>{plan.product_code}</td>
                                    <td>{plan.planned_quantity}</td>
                                    <td>{formatDateTime(plan.planned_start_datetime)}</td>
                                    <td>
                                        {plan.differences.map(d => (
                                            <div key={d.material_code} className="small">
                                                <span className="fw-bold">{d.material_code}</span> {d.material_name}: {describe(d)}
                                            </div>
                                        ))}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

export default BomResync;
