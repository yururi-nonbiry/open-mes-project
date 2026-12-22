import React, { useState } from 'react';
import { EMPTY_BOM_SEARCH, useBomMaster } from '../hooks/useBomMaster';
import { BillOfMaterial } from '../services/bomService';
import BomMasterTable from './bom/BomMasterTable';
import BomMasterModal from './bom/BomMasterModal';
import BomExplodeModal from './bom/BomExplodeModal';
import { useAuth } from '../hooks/useAuth';
import { t } from '../utils/terms';

const BomMasterCreation: React.FC = () => {
    const { items, pagination, isSearching, loading, error, fetchItems, search, changePage, deleteItem } = useBomMaster();
    const [criteria, setCriteria] = useState(EMPTY_BOM_SEARCH);
    // 既存の構成の変更・削除は管理者のみ(APIも管理者以外は拒否する)
    const { isStaff } = useAuth();

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingItem, setEditingItem] = useState<BillOfMaterial | null>(null);
    const [explodeTarget, setExplodeTarget] = useState<{ isOpen: boolean; product?: string }>({ isOpen: false });

    const openModal = (item: BillOfMaterial | null = null) => {
        setEditingItem(item);
        setIsModalOpen(true);
    };

    const closeModal = () => {
        setIsModalOpen(false);
        setEditingItem(null);
    };

    const handleSuccess = () => {
        fetchItems();
    };

    const handleSearch = (e: React.FormEvent) => {
        e.preventDefault();
        search(criteria);
    };

    const handleReset = () => {
        setCriteria(EMPTY_BOM_SEARCH);
        search(EMPTY_BOM_SEARCH);
    };

    return (
        <div className="container-fluid mt-2 goods-receipt-page">
            <div className="d-flex flex-wrap gap-2 mb-3">
                <button
                    type="button"
                    className="btn btn-primary fw-bold"
                    onClick={() => openModal(null)}
                >
                    ＋ 新規登録
                </button>
                <button
                    type="button"
                    className="btn btn-outline-secondary fw-bold"
                    onClick={() => setExplodeTarget({ isOpen: true })}
                >
                    構成の展開
                </button>
            </div>

            <div className="goods-receipt-filter-panel">
                <form className="receipt-search-inputs-row" onSubmit={handleSearch}>
                    <div className="receipt-search-field">
                        <label htmlFor="bom-search-product" className="receipt-search-label">親品目（コード・名称）</label>
                        <input
                            type="text"
                            id="bom-search-product"
                            className="form-control form-control-sm"
                            value={criteria.product}
                            onChange={(e) => setCriteria({ ...criteria, product: e.target.value })}
                            placeholder="親品目を入力..."
                        />
                    </div>
                    <div className="receipt-search-field">
                        <label htmlFor="bom-search-material" className="receipt-search-label">{t('使用部品（コード・名称）')}</label>
                        <input
                            type="text"
                            id="bom-search-material"
                            className="form-control form-control-sm"
                            value={criteria.material}
                            onChange={(e) => setCriteria({ ...criteria, material: e.target.value })}
                            placeholder={t('使用部品を入力...')}
                        />
                    </div>
                    <div className="receipt-search-actions">
                        <button type="submit" className="btn btn-primary btn-sm fw-bold px-3">検索</button>
                        <button type="button" className="btn btn-outline-secondary btn-sm" onClick={handleReset}>
                            条件リセット
                        </button>
                    </div>
                </form>
            </div>

            {error && <div className="alert alert-danger">{error}</div>}

            <BomMasterTable
                items={items}
                loading={loading}
                isSearching={isSearching}
                onEdit={isStaff ? openModal : undefined}
                onDelete={isStaff ? deleteItem : undefined}
                onExplode={(product) => setExplodeTarget({ isOpen: true, product })}
            />

            <div className="pagination-controls d-flex justify-content-center align-items-center mt-2 mb-3">
                <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={() => changePage(pagination.current_page - 1)}
                    disabled={loading || !pagination.previous}
                >
                    ← 前へ
                </button>
                <span className="mx-3 small fw-semibold text-secondary">
                    {pagination.count > 0
                        ? `ページ ${pagination.current_page} / ${pagination.total_pages} （全 ${pagination.count} 件）`
                        : '0 件'}
                </span>
                <button
                    type="button"
                    className="btn btn-outline-primary btn-sm"
                    onClick={() => changePage(pagination.current_page + 1)}
                    disabled={loading || !pagination.next}
                >
                    次へ →
                </button>
            </div>

            <BomMasterModal
                isOpen={isModalOpen}
                onClose={closeModal}
                onSuccess={handleSuccess}
                editingItem={editingItem}
            />

            <BomExplodeModal
                isOpen={explodeTarget.isOpen}
                onClose={() => setExplodeTarget({ isOpen: false })}
                initialProduct={explodeTarget.product}
            />
        </div>
    );
};

export default BomMasterCreation;
