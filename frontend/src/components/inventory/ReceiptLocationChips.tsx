import React from 'react';
import type { LocationCandidate } from '../../utils/shelfQr';

interface Props {
    /** 品番マスタに登録された入庫場所(主+追加) */
    candidates: LocationCandidate[];
    warehouse: string;
    location: string;
    onSelect: (candidate: LocationCandidate) => void;
    size?: 'sm' | 'md';
}

/**
 * 登録済みの入庫場所が複数あるときに、ワンタップで入庫先(倉庫・棚番)を切り替えるボタン群。
 * 入庫場所が1つ以下なら初期値で足りるため表示しない。
 */
const ReceiptLocationChips: React.FC<Props> = ({ candidates, warehouse, location, onSelect, size = 'md' }) => {
    if (candidates.length < 2) return null;
    return (
        <div className="mb-3">
            <div className="small text-muted mb-1">登録済みの入庫場所から選択</div>
            <div className="d-flex flex-wrap gap-2">
                {candidates.map(c => {
                    const selected = c.location === location.trim() && (!c.warehouse || c.warehouse === warehouse.trim());
                    return (
                        <button
                            key={`${c.warehouse}/${c.location}`}
                            type="button"
                            className={`btn ${size === 'sm' ? 'btn-sm' : ''} ${selected ? 'btn-primary' : 'btn-outline-primary'}`}
                            onClick={() => onSelect(c)}
                        >
                            {c.warehouse ? `${c.warehouse} / ` : ''}{c.location}
                        </button>
                    );
                })}
            </div>
        </div>
    );
};

export default ReceiptLocationChips;
