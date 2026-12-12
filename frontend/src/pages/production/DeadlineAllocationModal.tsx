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
}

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
const DeadlineAllocationModal: React.FC<DeadlineAllocationModalProps> = ({ isOpen, onClose, onAllocated }) => {
    const [dateFrom, setDateFrom] = useState(() => toDateInput(new Date()));
    const [dateTo, setDateTo] = useState(() => toDateInput(addDays(7)));
    const [merge, setMerge] = useState(false);
    const [step, setStep] = useState<Step>('input');
    const [results, setResults] = useState<DeadlineAllocationResult[]>([]);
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
            const rows = await productionService.allocateByDeadline({ dateFrom, dateTo, merge, dryRun });
            setResults(rows);
            setStep(dryRun ? 'confirm' : 'done');
            if (!dryRun) onAllocated();
        } catch (e) {
            setError((e as ApiErrorLike).message);
        } finally {
            setLoading(false);
        }
    };

    const targets = results.filter(r => r.status === 'success');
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
                        </p>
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
                            以下の内容で引き当てます(まだ引き当てていません)。「承認して引き当てる」を押すと実行します。
                            {merge && ' 同一品番の計画は統合計画にまとめます。'}
                        </div>
                        {renderTable(results)}
                        <div className="mt-2 small">
                            引き当てる: <strong>{targets.length}</strong> 件 / 引き当てない: <strong>{results.length - targets.length}</strong> 件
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
                                {loading ? '引当中...' : '承認して引き当てる'}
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

function renderTable(rows: DeadlineAllocationResult[], done = false) {
    if (rows.length === 0) {
        return <div className="text-center text-muted py-3">期間内に引当の対象になる生産計画がありません。</div>;
    }
    return (
        <div style={{ maxHeight: '360px', overflowY: 'auto' }}>
            <table className="table table-sm table-bordered align-middle mb-0">
                <thead className="table-light">
                    <tr><th>納期</th><th>計画</th><th>品番</th><th className="text-end">数量</th><th>{done ? '結果' : '判定'}</th><th>内容</th></tr>
                </thead>
                <tbody>
                    {rows.map(r => {
                        const st = STATUS_LABEL[r.status] ?? STATUS_LABEL.skipped;
                        const label = done && r.status === 'success' ? '引当済' : st.label;
                        return (
                            <tr key={r.plan_id}>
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
