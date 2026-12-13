import React, { useState } from 'react';
import Modal from '../../components/Modal';
import productionService from '../../services/productionService';
import type { DeadlineAllocationResult } from '../../types/production';
import type { ApiErrorLike } from '../../utils/api';

interface DeadlineAllocationModalProps {
    isOpen: boolean;
    onClose: () => void;
    /** 引当を実行した後(一覧を更新する) */
    onAllocated: () => void;
    /** 一覧の検索条件(API のクエリ形式)。指定があれば、その条件に合う計画の中で引き当てる */
    filters?: Record<string, string>;
}

const FILTER_LABELS: Record<string, string> = {
    plan_name: '計画名',
    product_code: '品番',
    status__in: '状態',
    production_plan_ref: '親計画',
    planned_start_datetime_after: '開始予定(から)',
    planned_start_datetime_before: '開始予定(まで)',
};
const filterSummary = (filters: Record<string, string>) =>
    Object.entries(filters).map(([k, v]) => `${FILTER_LABELS[k] ?? k}: ${v.replace('T23:59:59', '')}`);

const toDateInput = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const addDays = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return d; };
const formatDate = (value: string) => {
    const d = new Date(value);
    return isNaN(d.getTime()) ? value : d.toLocaleDateString('ja-JP');
};

type Step = 'input' | 'confirm' | 'done';

/** 納期の期間を指定し、材料がある計画を納期順に引き当てる(確認画面で承認してから引き当てる) */
const DeadlineAllocationModal: React.FC<DeadlineAllocationModalProps> = ({ isOpen, onClose, onAllocated, filters = {} }) => {
    const [dateFrom, setDateFrom] = useState(() => toDateInput(new Date()));
    const [dateTo, setDateTo] = useState(() => toDateInput(addDays(7)));
    const [merge, setMerge] = useState(false);
    const [step, setStep] = useState<Step>('input');
    const [results, setResults] = useState<DeadlineAllocationResult[]>([]);
    const [skippedCount, setSkippedCount] = useState(0);
    // 引き当てる行のチェック(行の source_plan_ids の先頭で識別する)
    const [checked, setChecked] = useState<Set<string>>(new Set());
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const close = () => {
        if (loading) return;
        setStep('input');
        setResults([]);
        setError(null);
        onClose();
    };

    const run = async (dryRun: boolean) => {
        setLoading(true);
        setError(null);
        try {
            const { results: rows, skippedCount: skipped } = await productionService.allocateByDeadline({
                dateFrom, dateTo, merge, dryRun, filters,
                // 本番はチェックした計画だけを引き当てる
                planIds: dryRun ? undefined : results.filter(r => checked.has(rowKey(r))).flatMap(r => r.source_plan_ids),
            });
            setResults(rows);
            if (dryRun) {
                setSkippedCount(skipped);
                setChecked(new Set(rows.filter(r => r.status === 'success').map(rowKey)));
            }
            setStep(dryRun ? 'confirm' : 'done');
            if (!dryRun) onAllocated();
        } catch (e) {
            setError((e as ApiErrorLike).message);
        } finally {
            setLoading(false);
        }
    };

    const candidates = results.filter(r => r.status === 'success');
    const targets = candidates.filter(r => checked.has(rowKey(r)));
    const toggleRow = (r: DeadlineAllocationResult, on: boolean) => setChecked(prev => {
        const next = new Set(prev);
        if (on) next.add(rowKey(r)); else next.delete(rowKey(r));
        return next;
    });
    const toggleAllRows = (on: boolean) => setChecked(on ? new Set(candidates.map(rowKey)) : new Set());
    const conditions = filterSummary(filters);
    const periodInvalid = !dateFrom || !dateTo || dateFrom > dateTo;

    return (
        <Modal isOpen={isOpen} onClose={close} maxWidth="860px" ariaLabel="納期順に自動引当">
            <div className="p-3">
                <h5 className="fw-bold mb-3 border-bottom pb-2">納期順に自動引当</h5>

                {step === 'input' && (
                    <>
                        <p className="small text-muted">
                            納期(完了予定日)が指定した期間内の生産計画を、納期の早い順に見ていき、必要な部品がすべてそろう計画だけを引き当てます。
                            在庫が足りない計画は引き当てず、その在庫は後ろの計画に回します。
                            確認画面で、引き当てる計画をチェックして選べます。
                        </p>
                        {conditions.length > 0 ? (
                            <div className="alert alert-secondary small py-2">
                                一覧の検索条件に合う計画の中で引き当てます。<br />
                                <span className="text-muted">{conditions.join(' / ')}</span>
                            </div>
                        ) : (
                            <div className="small text-muted mb-2">一覧に検索条件がないため、期間内のすべての計画が対象です。</div>
                        )}
                        <div className="d-flex align-items-center gap-2 mb-3">
                            <label className="fw-bold small mb-0" htmlFor="deadline-from">納期</label>
                            <input id="deadline-from" type="date" className="form-control form-control-sm" style={{ width: '170px' }}
                                value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
                            <span>〜</span>
                            <input aria-label="納期の終了日" type="date" className="form-control form-control-sm" style={{ width: '170px' }}
                                value={dateTo} onChange={e => setDateTo(e.target.value)} />
                        </div>
                        <div className="form-check mb-2">
                            <input id="deadline-merge" type="checkbox" className="form-check-input" checked={merge}
                                onChange={e => setMerge(e.target.checked)} />
                            <label className="form-check-label" htmlFor="deadline-merge">
                                同じ構成部品(同一品番)の計画をまとめて引き当てる
                                <div className="small text-muted">
                                    統合計画にまとめて在庫を判定します。まとめて賄えないときは、計画ごとに判定します。
                                </div>
                            </label>
                        </div>
                        {dateFrom > dateTo && dateTo && <div className="text-danger small">開始日が終了日より後になっています。</div>}
                    </>
                )}

                {step === 'confirm' && (
                    <>
                        <div className="alert alert-info small">
                            在庫で賄える計画の一覧です(まだ引き当てていません)。引き当てる計画にチェックを付けて、「チェックした計画を引き当てる」を押してください。
                            {merge && ' 同一品番の計画は統合計画にまとめます。'}
                        </div>
                        {renderTable(results, false, { checked, onToggle: toggleRow, onToggleAll: toggleAllRows })}
                        <div className="mt-2 small">
                            チェックした計画: <strong>{targets.length}</strong> / {candidates.length} 件
                            {skippedCount > 0 && <span className="text-muted ms-2">(在庫が足りないなどで対象外: {skippedCount}件)</span>}
                        </div>
                    </>
                )}

                {step === 'done' && (
                    <>
                        <div className="alert alert-success small">
                            {results.filter(r => r.status === 'success').length} 件の計画を引き当てました。
                        </div>
                        {renderTable(results, true)}
                    </>
                )}

                {error && <div className="alert alert-danger small mt-3 mb-0">{error}</div>}

                <div className="d-flex justify-content-end gap-2 mt-4">
                    {step === 'input' && (
                        <>
                            <button type="button" className="btn btn-outline-secondary" onClick={close}>キャンセル</button>
                            <button type="button" className="btn btn-primary fw-bold" disabled={loading || periodInvalid} onClick={() => run(true)}>
                                {loading ? '確認中...' : '引当内容を確認'}
                            </button>
                        </>
                    )}
                    {step === 'confirm' && (
                        <>
                            <button type="button" className="btn btn-outline-secondary" disabled={loading} onClick={() => setStep('input')}>戻る</button>
                            <button type="button" className="btn btn-primary fw-bold" disabled={loading || targets.length === 0} onClick={() => run(false)}>
                                {loading ? '引当中...' : `チェックした計画を引き当てる(${targets.length}件)`}
                            </button>
                        </>
                    )}
                    {step === 'done' && (
                        <button type="button" className="btn btn-primary" onClick={close}>閉じる</button>
                    )}
                </div>
            </div>
        </Modal>
    );
};

const STATUS_LABEL: Record<string, { label: string; className: string }> = {
    success: { label: '引当する', className: 'bg-success' },
    skipped: { label: '引当しない', className: 'bg-secondary' },
    error: { label: 'エラー', className: 'bg-danger' },
};

const rowKey = (r: DeadlineAllocationResult) => r.source_plan_ids.join(',');

interface CheckControl {
    checked: Set<string>;
    onToggle: (r: DeadlineAllocationResult, on: boolean) => void;
    onToggleAll: (on: boolean) => void;
}

function renderTable(rows: DeadlineAllocationResult[], done = false, check?: CheckControl) {
    if (rows.length === 0) {
        return <div className="text-center text-muted py-3">期間内に、在庫で賄えて引き当てられる生産計画がありません。</div>;
    }
    const selectable = rows.filter(r => r.status === 'success');
    const allOn = !!check && selectable.length > 0 && selectable.every(r => check.checked.has(rowKey(r)));
    return (
        <div style={{ maxHeight: '360px', overflowY: 'auto' }}>
            <table className="table table-sm table-bordered align-middle mb-0">
                <thead className="table-light">
                    <tr>
                        {check && (
                            <th style={{ width: '36px' }}>
                                <input type="checkbox" className="form-check-input" aria-label="すべてチェック"
                                    checked={allOn} onChange={e => check.onToggleAll(e.target.checked)} />
                            </th>
                        )}
                        <th>納期</th><th>計画</th><th>品番</th><th className="text-end">数量</th><th>{done ? '結果' : '判定'}</th><th>内容</th></tr>
                </thead>
                <tbody>
                    {rows.map(r => {
                        const st = STATUS_LABEL[r.status] ?? STATUS_LABEL.skipped;
                        const label = done && r.status === 'success' ? '引当済' : st.label;
                        return (
                            <tr key={r.plan_id}>
                                {check && (
                                    <td>
                                        {r.status === 'success' && (
                                            <input type="checkbox" className="form-check-input" aria-label={`${r.plan_name}を引き当てる`}
                                                checked={check.checked.has(rowKey(r))} onChange={e => check.onToggle(r, e.target.checked)} />
                                        )}
                                    </td>
                                )}
                                <td className="text-nowrap">{formatDate(r.planned_end_datetime)}</td>
                                <td>
                                    {r.plan_name}
                                    {(r.merged_from?.length ?? 0) > 0 && <div className="small text-muted">統合元: {r.merged_from!.join('、')}</div>}
                                </td>
                                <td>{r.product_code}{r.product_name && <div className="small text-muted">{r.product_name}</div>}</td>
                                <td className="text-end">{r.planned_quantity}</td>
                                <td><span className={`badge ${st.className}`}>{label}</span></td>
                                <td className="small">{r.message}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

export default DeadlineAllocationModal;
