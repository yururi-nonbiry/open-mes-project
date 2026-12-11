import { useState, useEffect, useRef, useCallback } from 'react';
import WarehouseLocationMapModal from '../inventory/WarehouseLocationMapModal';
import { Container, Form, Button, Row, Col, Card, Badge, Modal, Spinner, Alert, Pagination as BootstrapPagination, InputGroup } from 'react-bootstrap';
import authFetch, { handleError } from '../../utils/api';
import { useWorkCenters } from '../../hooks/useWorkCenters';
import inventoryService, { SalesOrder, validateIssueQuantity } from '../../services/inventoryService';
import { useQrScanner } from '../../hooks/useQrScanner';
import { useScanMode } from '../../hooks/useScanMode';
import { useScreenColumns } from '../../hooks/useScreenColumns';
import {
    GOODS_ISSUE_MOBILE_COLUMNS, GOODS_ISSUE_MOBILE_DATA_TYPE, GOODS_ISSUE_MOBILE_QUANTITY_FIELDS,
} from '../../config/mobileColumns';
import QrScannerOverlay from '../../components/common/QrScannerOverlay';
import CameraIcon from '../../components/common/CameraIcon';
import './MobileLocationTransferPage.css'; // スタイルを再利用
import type { FormEvent } from 'react';
import { errorMessage } from './mobileTypes';
import { useScheduleDateDefaults } from '../../hooks/useScheduleDateDefaults';
import { useDelayedClose } from '../../hooks/useDelayedClose';
import type { ScheduleDateDefaults } from '../../services/scheduleDateDefaultsService';
import type { CameraState, MobileMessage, QrActionResponse, ScanTargetSetter } from './mobileTypes';
import { t } from '../../utils/terms';

const MobileGoodsIssuePageContent = ({ dateDefaults }: { dateDefaults: ScheduleDateDefaults }) => {
    // State for data and UI
    const [salesOrders, setSalesOrders] = useState<SalesOrder[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // State for search inputs
    const [searchQueryInput, setSearchQueryInput] = useState('');
    const [searchStatusInput, setSearchStatusInput] = useState('pending');
    const [dateFromInput, setDateFromInput] = useState(dateDefaults.from);
    const [dateToInput, setDateToInput] = useState(dateDefaults.to);
    const [groupByLine, setGroupByLine] = useState(false);
    const workCenters = useWorkCenters();

    // State for committed search params that trigger fetch
    const [committedSearchParams, setCommittedSearchParams] = useState({ q: '', status: 'pending', from: dateDefaults.from, to: dateDefaults.to });

    // State for pagination
    const [currentPage, setCurrentPage] = useState(1);
    const [totalPages, setTotalPages] = useState(0);
    const [totalCount, setTotalCount] = useState(0);
    const pageSize = 25;

    // 出庫元ロケーション地図
    const [mapOrderId, setMapOrderId] = useState<string | number | null>(null);

    // State for modal
    const [showModal, setShowModal] = useState(false);
    const [selectedOrder, setSelectedOrder] = useState<SalesOrder | null>(null);
    const [quantityToShip, setQuantityToShip] = useState('');
    const [modalMessage, setModalMessage] = useState<MobileMessage>({ text: '', type: '' });
    const [isSubmitting, setIsSubmitting] = useState(false);
    // 成功後に閉じるまでの間も送信を受け付けず、閉じた・開き直したら予約を取り消す(前回の予約で勝手に閉じないように)
    const { schedule: scheduleClose, cancel: cancelClose, closing } = useDelayedClose();

    // カメラの状態
    const [cameraState, setCameraState] = useState<CameraState>({
        isOpen: false,
        targetSetter: null,
    });
    const videoRef = useRef<HTMLVideoElement>(null);


    const fetchSalesOrders = useCallback(async (page: number, query: string, status: string, from: string, to: string, grouped: boolean) => {
        setLoading(true);
        setError(null);
        
        try {
            const data = await inventoryService.getIssuableSalesOrders({ page, pageSize, q: query, status, expectedFrom: from, expectedTo: to, groupByLine: grouped });
            setSalesOrders(data.results || []);
            setTotalPages(data.total_pages || 0);
            setTotalCount(data.count || 0);
        } catch (e) {
            setError(errorMessage(e));
            setSalesOrders([]);
            setTotalPages(0);
            setTotalCount(0);
        } finally {
            setLoading(false);
        }
    }, [pageSize]);

    // Effect to fetch data when page or committed search params change
    useEffect(() => {
        fetchSalesOrders(currentPage, committedSearchParams.q, committedSearchParams.status, committedSearchParams.from, committedSearchParams.to, groupByLine);
    }, [currentPage, committedSearchParams, groupByLine, fetchSalesOrders]);

    // --- Camera Scan Logic ---
    const startCameraScan = (targetSetter: ScanTargetSetter) => {
        setCameraState({ isOpen: true, targetSetter: targetSetter });
    };

    const stopCameraScan = useCallback(() => {
        setCameraState({ isOpen: false, targetSetter: null });
    }, []);

    const [scanMode, setScanMode] = useScanMode();
    useQrScanner({
      mode: scanMode,
      isOpen: cameraState.isOpen,
      videoRef,
      onResult: (text) => {
        setCameraState({ isOpen: false, targetSetter: null });
        handleQrCodeResult(text, cameraState.targetSetter);
      },
      onError: (err) => {
        console.error(err);
        setError('カメラの起動に失敗しました。');
        setCameraState({ isOpen: false, targetSetter: null });
      },
    });
    
    const handleOpenModal = useCallback((order: SalesOrder) => {
        setSelectedOrder(order);
        setQuantityToShip(order.remaining_quantity > 0 ? String(order.remaining_quantity) : '1');
        setModalMessage({ text: '', type: '' });
        setIsSubmitting(false);
        setShowModal(true);
    }, []);

    const handleQrCodeResult = useCallback(async (decodedText: string, defaultSetter: ScanTargetSetter | null) => {
        setLoading(true);
        setError(null);

        try {
            const response = await authFetch('/api/base/qr-code-actions/execute/', {
                method: 'POST',
                body: JSON.stringify({ qr_data: decodedText }),
            });

            if (response.status === 404) {
                if (defaultSetter) defaultSetter(decodedText);
                return;
            }

            await handleError(response, `サーバーエラー: ${response.status}`);

            const data: QrActionResponse = await response.json();
            const { updateSearch } = data.result || {};

            if (updateSearch) {
                setSearchQueryInput(updateSearch);
                setCommittedSearchParams(prev => ({ ...prev, q: updateSearch, status: searchStatusInput }));
                setCurrentPage(1);
            } else if (defaultSetter) {
                defaultSetter(decodedText);
            }
        } catch (err) {
            setError(`QRコード処理エラー: ${errorMessage(err)}`);
        } finally {
            setLoading(false);
        }
    }, [searchStatusInput]);
    
    const handleSearch = (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setCurrentPage(1);
        setCommittedSearchParams({ q: searchQueryInput, status: searchStatusInput, from: dateFromInput, to: dateToInput });
    };

    const handleReset = () => {
        setSearchQueryInput('');
        setSearchStatusInput('pending');
        setDateFromInput(dateDefaults.from);
        setDateToInput(dateDefaults.to);
        setGroupByLine(false);
        setCurrentPage(1);
        setCommittedSearchParams({ q: '', status: 'pending', from: dateDefaults.from, to: dateDefaults.to });
    };

    const handleCloseModal = () => {
        cancelClose();
        setShowModal(false);
        setSelectedOrder(null);
    };

    const handleIssueSubmit = async () => {
        if (!selectedOrder) return;

        setModalMessage({ text: '', type: '' });
        const validationError = validateIssueQuantity(quantityToShip, selectedOrder.remaining_quantity);
        if (validationError) {
            setModalMessage({ text: validationError, type: 'danger' });
            return;
        }

        setIsSubmitting(true);

        try {
            const result = await inventoryService.issueSalesOrder(selectedOrder.id, parseInt(quantityToShip, 10));

            if (result.ok) {
                setModalMessage({ text: result.message, type: 'success' });
                scheduleClose(() => {
                    handleCloseModal();
                    // Re-fetch data for the current page
                    fetchSalesOrders(currentPage, committedSearchParams.q, committedSearchParams.status, committedSearchParams.from, committedSearchParams.to, groupByLine);
                }, 1500);
            } else {
                setModalMessage({ text: result.message, type: 'danger' });
            }
        } catch (err) {
            console.error('Error processing issue:', err);
            setModalMessage({ text: '通信エラーが発生しました。', type: 'danger' });
        } finally {
            setIsSubmitting(false);
        }
    };
    
    const columns = useScreenColumns(GOODS_ISSUE_MOBILE_DATA_TYPE, GOODS_ISSUE_MOBILE_COLUMNS);
    const textColumns = columns.filter(c => c.name !== 'expected_shipment' && !GOODS_ISSUE_MOBILE_QUANTITY_FIELDS.includes(c.name));
    const quantityColumns = columns.filter(c => GOODS_ISSUE_MOBILE_QUANTITY_FIELDS.includes(c.name));
    const shipmentColumn = columns.find(c => c.name === 'expected_shipment');
    const fieldValue = (order: SalesOrder, name: string): string => {
        if (name === 'purpose') return order.purpose || '汎用';
        const value = (order as unknown as Record<string, unknown>)[name];
        return value === null || value === undefined || value === '' ? 'N/A' : String(value);
    };

    const renderPaginationInfo = () => {
        if (loading && !salesOrders.length) return '読み込み中...';
        if (error) return <span className="text-danger">エラーが発生しました</span>;
        if (totalCount === 0) return t('該当する出庫予定はありません。');
        const startItem = (currentPage - 1) * pageSize + 1;
        const endItem = Math.min(startItem + pageSize - 1, totalCount);
        return `全 ${totalCount} 件中 ${startItem} - ${endItem} 件を表示 (ページ ${currentPage} / ${totalPages})`;
    };

    const renderPaginationControls = () => {
        if (totalPages <= 1) return null;
        
        const items = [];
        const startPage = Math.max(1, currentPage - 2);
        const endPage = Math.min(totalPages, currentPage + 2);

        for (let number = startPage; number <= endPage; number++) {
            items.push(
                <BootstrapPagination.Item key={number} active={number === currentPage} onClick={() => setCurrentPage(number)}>
                    {number}
                </BootstrapPagination.Item>
            );
        }

        return (
            <BootstrapPagination className="justify-content-center">
                <BootstrapPagination.Prev onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1} />
                {items}
                <BootstrapPagination.Next onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} />
            </BootstrapPagination>
        );
    };

  return (
    <Container>
        <h1 className="mb-3">{t('完成品の出庫')}</h1>

        <div id="search-criteria-area" className="mb-3 p-3 border rounded bg-light">
            <Form onSubmit={handleSearch}>
                <Row className="g-2 mb-2">
                    <Col md={9} xs={12}>
                        <Form.Group controlId="search-q">
                            <Form.Label className="form-label-sm">検索 (受注番号/品番/倉庫):</Form.Label>
                            <InputGroup size="sm">
                                <Form.Control
                                    type="text"
                                    placeholder="受注番号, 品番, 倉庫で検索"
                                    value={searchQueryInput}
                                    onChange={(e) => setSearchQueryInput(e.target.value)}
                                    onKeyDown={(e) => {
                                        // バーコードリーダー(Enter送信)の読取: QRコードアクションに一致すれば実行、なければ通常の検索
                                        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                                        const text = e.currentTarget.value.trim();
                                        if (!text) return; // 空欄は通常のフォーム送信(検索)に任せる
                                        e.preventDefault();
                                        handleQrCodeResult(text, (value) => {
                                            setSearchQueryInput(value);
                                            setCommittedSearchParams({ q: value, status: searchStatusInput, from: dateFromInput, to: dateToInput });
                                            setCurrentPage(1);
                                        });
                                    }}
                                />
                                <Button variant="outline-secondary" type="button" onClick={() => startCameraScan((value) => {
                                    // 読み取った値で検索まで行う(入力欄に入れるだけでは検索されない)
                                    setSearchQueryInput(value);
                                    setCommittedSearchParams({ q: value, status: searchStatusInput, from: dateFromInput, to: dateToInput });
                                    setCurrentPage(1);
                                })} title="カメラでスキャン" aria-label="カメラでスキャン"><CameraIcon /></Button>
                            </InputGroup>
                        </Form.Group>
                    </Col>
                    <Col md={3} xs={12}>
                        <Form.Group controlId="search-status">
                            <Form.Label className="form-label-sm">ステータス:</Form.Label>
                            <Form.Select
                                size="sm"
                                value={searchStatusInput}
                                onChange={(e) => setSearchStatusInput(e.target.value)}
                            >
                                <option value="">すべて</option>
                                <option value="pending">{t('未出庫')}</option>
                                <option value="shipped">{t('出庫済み')}</option>
                                <option value="canceled">キャンセル</option>
                            </Form.Select>
                        </Form.Group>
                    </Col>
                </Row>
                <Row className="g-2 mb-2">
                    <Col xs={6}>
                        <Form.Group controlId="search-date-from">
                            <Form.Label className="form-label-sm">{t('出庫予定日(開始):')}</Form.Label>
                            <Form.Control size="sm" type="date" value={dateFromInput} onChange={(e) => setDateFromInput(e.target.value)} />
                        </Form.Group>
                    </Col>
                    <Col xs={6}>
                        <Form.Group controlId="search-date-to">
                            <Form.Label className="form-label-sm">{t('出庫予定日(終了):')}</Form.Label>
                            <Form.Control size="sm" type="date" value={dateToInput} onChange={(e) => setDateToInput(e.target.value)} />
                        </Form.Group>
                    </Col>
                </Row>
                <Form.Check
                    className="mb-2"
                    type="checkbox"
                    id="group-by-line"
                    label="ラインごとにまとめて表示"
                    checked={groupByLine}
                    onChange={(e) => { setGroupByLine(e.target.checked); setCurrentPage(1); }}
                />
                <Row className="g-2">
                    <Col xs={6}>
                        <Button variant="secondary" className="w-100" type="button" onClick={handleReset}>リセット</Button>
                    </Col>
                    <Col xs={6}>
                        <Button variant="primary" type="submit" className="w-100">検索</Button>
                    </Col>
                </Row>
            </Form>
        </div>

        <p className="text-muted">{renderPaginationInfo()}</p>

        <div id="sales-order-list" className="list-container">
            {loading && !salesOrders.length ? (
                <div className="text-center"><Spinner animation="border" /></div>
            ) : error ? (
                <Alert variant="danger">{error}</Alert>
            ) : salesOrders.length > 0 ? (
                salesOrders.map((order, index) => {
                  const lineCode = order.line || '';
                  const showLineHeader = groupByLine && (index === 0 || (salesOrders[index - 1].line || '') !== lineCode);
                  const lineName = workCenters.find(w => w.code === lineCode)?.name;
                  return (
                    <div key={order.id}>
                    {showLineHeader && (
                        <h6 className="bg-secondary text-white rounded px-2 py-1 mb-2">
                            {lineCode ? `${lineCode}${lineName ? `（${lineName}）` : ''}` : t('出庫先ライン未指定')}
                        </h6>
                    )}
                    <Card className="mb-3">
                        <Card.Header className="d-flex justify-content-between align-items-center">
                            <h5 className="mb-0">{order.order_number || 'N/A'}</h5>
                            <Badge bg="info" text="dark">{order.status_display || ''}</Badge>
                        </Card.Header>
                        <Card.Body>
                            {textColumns.length > 0 && (
                                <p className="card-text mb-2">
                                    {textColumns.map(c => (
                                        <span key={c.name} className="d-block"><strong>{c.title}:</strong> {fieldValue(order, c.name)}</span>
                                    ))}
                                </p>
                            )}
                            {quantityColumns.length > 0 && (
                                <Row className="text-center border-top border-bottom py-2">
                                    {quantityColumns.map(c => (
                                        <Col key={c.name}>
                                            <small className="text-muted d-block">{c.title}</small>
                                            <span className={`fs-5 fw-bold ${c.name === 'remaining_quantity' ? 'text-danger' : ''}`}>
                                                {fieldValue(order, c.name)}
                                            </span>
                                        </Col>
                                    ))}
                                </Row>
                            )}
                            {shipmentColumn && (
                                <p className="card-text mt-2 mb-0">
                                    <small className="text-muted">
                                        {shipmentColumn.title}: {order.expected_shipment ? new Date(order.expected_shipment).toLocaleDateString() : '未定'}
                                    </small>
                                </p>
                            )}
                        </Card.Body>
                        <Card.Footer className="bg-white border-0 p-2">
                            <Button variant="outline-secondary" className="w-100 mb-2" onClick={() => setMapOrderId(order.id)}>
                                地図で確認
                            </Button>
                            <Button
                                variant="success"
                                className="w-100"
                                onClick={() => handleOpenModal(order)}
                                disabled={order.remaining_quantity <= 0 || order.status !== 'pending'}
                            >
                                {t('出庫処理')}
                            </Button>
                        </Card.Footer>
                    </Card>
                    </div>
                  );
                })
            ) : (
                <Alert variant="secondary" className="text-center">データがありません。</Alert>
            )}
        </div>
        
        <div id="pagination-controls" className="d-flex justify-content-center mt-3">
            {renderPaginationControls()}
        </div>

        <WarehouseLocationMapModal isOpen={mapOrderId !== null} onClose={() => setMapOrderId(null)} orderId={mapOrderId} />

        {/* Issue Modal */}
        <Modal show={showModal} onHide={handleCloseModal} centered>
            <Modal.Header closeButton>
                <Modal.Title>{t('出庫処理')}</Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {selectedOrder && (
                    <Form onSubmit={(e) => { e.preventDefault(); handleIssueSubmit(); }}>
                        <Form.Group className="mb-3">
                            <Form.Label>受注番号:</Form.Label>
                            <Form.Control type="text" defaultValue={selectedOrder.order_number} readOnly />
                        </Form.Group>
                        <Form.Group className="mb-3">
                            <Form.Label>品番:</Form.Label>
                            <Form.Control type="text" defaultValue={selectedOrder.item ?? undefined} readOnly />
                        </Form.Group>
                        <Form.Group className="mb-3">
                            <Form.Label>倉庫:</Form.Label>
                            <Form.Control type="text" defaultValue={selectedOrder.warehouse ?? undefined} readOnly />
                        </Form.Group>
                        <Form.Group className="mb-3">
                            <Form.Label>残数量:</Form.Label>
                            <Form.Control type="number" defaultValue={selectedOrder.remaining_quantity} readOnly />
                        </Form.Group>
                        <Form.Group className="mb-3">
                            <Form.Label>{t('今回出庫数量:')}</Form.Label>
                            <Form.Control
                                type="number"
                                value={quantityToShip}
                                onChange={(e) => setQuantityToShip(e.target.value)}
                                min="1"
                                max={selectedOrder.remaining_quantity}
                                required
                                autoFocus
                            />
                        </Form.Group>
                    </Form>
                )}
                {modalMessage.text && (
                    <Alert variant={modalMessage.type} className="mt-3">{modalMessage.text}</Alert>
                )}
            </Modal.Body>
            <Modal.Footer className="justify-content-center gap-2">
                <Button variant="secondary" className="btn-lg flex-fill" onClick={handleCloseModal} disabled={isSubmitting}>
                    キャンセル
                </Button>
                <Button variant="primary" className="btn-lg flex-fill" onClick={handleIssueSubmit} disabled={isSubmitting || closing}>
                    {isSubmitting ? <><Spinner as="span" animation="border" size="sm" /> 処理中...</> : t('出庫実行')}
                </Button>
            </Modal.Footer>
        </Modal>

        {/* Camera View */}
        {cameraState.isOpen && (
        <QrScannerOverlay videoRef={videoRef} onClose={stopCameraScan} mode={scanMode} onModeChange={setScanMode} />
      )}
    </Container>
  );
};

// 予定日フィルタの初期値(管理者設定。入庫・出庫共通)の取得を待ってから画面を描画する
const MobileGoodsIssuePage = () => {
  const dateDefaults = useScheduleDateDefaults();
  if (!dateDefaults) return <div className="p-4 text-center text-muted">読み込み中...</div>;
  return <MobileGoodsIssuePageContent dateDefaults={dateDefaults} />;
};

export default MobileGoodsIssuePage;