import { useState, useEffect, useCallback, useRef } from 'react';
import { applyShelfInput, judgeScannedShelf, parseShelfQr } from '../../utils/shelfQr';
import type { ShelfQr } from '../../utils/shelfQr';
import authFetch, { ApiError, handleError } from '../../utils/api';
import inventoryService from '../../services/inventoryService';
import type { ReceiptRecord } from '../../services/inventoryService';
import { useQrScanner } from '../../hooks/useQrScanner';
import { useScanMode } from '../../hooks/useScanMode';
import receiptLocationCheckService from '../../services/receiptLocationCheckService';
import type { ReceiptLocationCheckMode } from '../../services/receiptLocationCheckService';
import { useScreenColumns } from '../../hooks/useScreenColumns';
import { headingText } from '../../config/columnSettings';
import { GOODS_RECEIPT_MOBILE_COLUMNS, GOODS_RECEIPT_MOBILE_DATA_TYPE } from '../../config/mobileColumns';
import QrScannerOverlay from '../../components/common/QrScannerOverlay';
import { useStockPurposes } from '../../hooks/useStockPurposes';
import { useScheduleDateDefaults } from '../../hooks/useScheduleDateDefaults';
import { useDelayedClose } from '../../hooks/useDelayedClose';
import { useDefaultLocationConfirm } from '../../hooks/useDefaultLocationConfirm';
import type { ScheduleDateDefaults } from '../../services/scheduleDateDefaultsService';
import ReceiptLocationMap from '../../components/common/ReceiptLocationMap';
import ReceiptLocationChips from '../../components/inventory/ReceiptLocationChips';
import CameraIcon from '../../components/common/CameraIcon';
import './MobileGoodsReceiptPage.css';
import './MobileLocationTransferPage.css'; // スタイルを再利用
import type { ChangeEvent, FormEvent } from 'react';
import type { PurchaseOrderRow, CellValue } from '../types/listPage';
import { errorMessage } from './mobileTypes';
import type { CameraState, QrActionResponse, ScanTargetSetter } from './mobileTypes';

// 発注の残数量(数量 - 入庫済数量)
const remainingOf = (order: PurchaseOrderRow) => (order.quantity ?? 0) - (order.received_quantity ?? 0);

const MobileGoodsReceiptPageContent = ({ dateDefaults }: { dateDefaults: ScheduleDateDefaults }) => {
  // デフォルト入庫棚番の登録確認(PC の入庫画面と共通)
  const { pending: defaultLocationConfirm, confirm: confirmRegisterDefaultLocation, answer: answerRegisterDefaultLocation } = useDefaultLocationConfirm();

  // State for purchase orders, loading/error status
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrderRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // State for search
  const [searchTerm, setSearchTerm] = useState('');
  const [dateFrom, setDateFrom] = useState(dateDefaults.from);
  const [dateTo, setDateTo] = useState(dateDefaults.to);

  // 表示対象: 未入庫(入庫できるもの) / 全件(入庫済みを含む。キャンセルを除く)
  const [listMode, setListMode] = useState<'receivable' | 'all'>(() => (localStorage.getItem('mobileGoodsReceipt.listMode') === 'receivable' ? 'receivable' : 'all'));

  // 入庫実行後の処理(管理者設定)と、棚QRの確認状態
  const [checkMode, setCheckMode] = useState<ReceiptLocationCheckMode>('none');
  const [verify, setVerify] = useState<{ phase: 'ask' | 'mismatch' | 'invalid'; scanned?: ShelfQr } | null>(null);
  useEffect(() => { receiptLocationCheckService.get().then(setCheckMode); }, []);

  // 入庫済みの数量修正・取消用
  const [fixOrder, setFixOrder] = useState<PurchaseOrderRow | null>(null);
  const [receipts, setReceipts] = useState<ReceiptRecord[]>([]);
  const [fixQuantities, setFixQuantities] = useState<Record<string, string>>({});
  const [fixLoading, setFixLoading] = useState(false);
  const [fixError, setFixError] = useState('');
  const [fixSuccess, setFixSuccess] = useState('');

  // State for pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  // State for the receipt processing form (acting as a modal)
  const [selectedOrder, setSelectedOrder] = useState<PurchaseOrderRow | null>(null);
  const [receiptFormData, setReceiptFormData] = useState({ received_quantity: '', location: '', warehouse: '', purpose: '' });
  const stockPurposes = useStockPurposes();
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  // カメラの状態
  const [cameraState, setCameraState] = useState<CameraState>({
    isOpen: false,
    targetSetter: null,
  });
  const videoRef = useRef<HTMLVideoElement>(null);


  // API call to fetch purchase order data
  const fetchPurchaseOrders = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    const params = new URLSearchParams();
    if (searchTerm) {
      // General search for mobile view
      params.append('search_q', searchTerm);
    }
    if (dateFrom) params.append('search_expected_arrival_from', dateFrom);
    if (dateTo) params.append('search_expected_arrival_to', dateTo);
    params.append('page', String(currentPage));
    params.append('search_status', listMode === 'receivable' ? 'receivable' : 'active'); // 未入庫と、残数量のある一部入庫 / キャンセル以外の全件
    const apiUrl = `/api/inventory/purchase-orders/?${params.toString()}`;

    try {
      const response = await authFetch(apiUrl);
      if (!response.ok) {
        throw new Error(`Network response was not ok: ${response.statusText}`);
      }
      const data = await response.json();
      setPurchaseOrders(data.results);
      setTotalPages(data.total_pages || 1);
      setTotalCount(data.count || 0);
    } catch (err) {
      setError('入庫予定データの取得中にエラーが発生しました。');
      console.error('Error fetching purchase order data:', err);
    } finally {
      setIsLoading(false);
    }
  }, [searchTerm, dateFrom, dateTo, currentPage, listMode]);

  // Initial data fetch and on search term change (debounced)
  useEffect(() => {
    const handler = setTimeout(() => {
      fetchPurchaseOrders();
    }, 500);
    return () => clearTimeout(handler);
  }, [searchTerm, fetchPurchaseOrders]);

  // --- Camera Scan Logic ---
  const startCameraScan = (targetSetter: ScanTargetSetter, mode: 'search' | 'field' = 'search') => {
    setCameraState({ isOpen: true, targetSetter, mode });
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
      const { targetSetter, mode } = cameraState;
      setCameraState({ isOpen: false, targetSetter: null });
      if (mode === 'field') {
        targetSetter?.(text);
      } else {
        handleQrCodeResult(text, targetSetter);
      }
    },
    onError: (err) => {
      console.error(err);
      setError('カメラの起動に失敗しました。');
      setCameraState({ isOpen: false, targetSetter: null });
    },
  });

  const openReceiptForm = useCallback((order: PurchaseOrderRow) => {
    const remainingQuantity = remainingOf(order);
    setSelectedOrder(order);
    setVerify(null);
    setReceiptFormData({
      received_quantity: remainingQuantity > 0 ? String(remainingQuantity) : '',
      ...inventoryService.getReceiptDestinationDefaults(order),
      purpose: order.purpose || '',
    });
    setFormError('');
    setFormSuccess('');
  }, []);

  const handleQrCodeResult = useCallback(async (decodedText: string, defaultSetter: ScanTargetSetter | null) => {
    setIsLoading(true);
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
        setSearchTerm(updateSearch);
        setCurrentPage(1);
      } else if (defaultSetter) {
        defaultSetter(decodedText);
      }
    } catch (err) {
      setError(`QRコード処理エラー: ${errorMessage(err)}`);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const closeReceiptForm = () => {
    // 完了後の自動クローズを待たずに閉じた場合も、予約を取り消して次の入庫を受け付ける
    cancelClose();
    receiptSubmittingRef.current = false;
    setVerify(null);
    setSelectedOrder(null);
  };

  const handleReceiptFormChange = (e: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setReceiptFormData(prev => inventoryService.applyReceiptFormChange(prev, name, value, selectedOrder));
  };

  const receiptSubmittingRef = useRef(false);
  // 成功後に閉じるまでの間も送信を受け付けず、閉じた・開き直したら予約を取り消す(前回の予約で勝手に閉じないように)
  const { schedule: scheduleClose, cancel: cancelClose } = useDelayedClose();

  const handleReceiptSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');

    const receivedQuantity = parseInt(receiptFormData.received_quantity, 10);
    if (isNaN(receivedQuantity) || receivedQuantity <= 0) {
      setFormError('入庫数量は正の整数である必要があります。');
      return;
    }
    if (selectedOrder && receivedQuantity > remainingOf(selectedOrder)) {
      setFormError('入庫数量が残数量を超えています。');
      return;
    }

    if (!selectedOrder) return;
    // 棚QRで入庫先を確認する設定のときは、読み込みを求めてから入庫する
    if (checkMode !== 'none') {
      setVerify({ phase: 'ask' });
      return;
    }
    await executeReceipt(receivedQuantity);
  };

  // 棚QRの読取結果を、登録済みの入庫場所(無ければ入力されている倉庫・棚番)と照合する。一致すれば入庫する
  const registeredLocations = selectedOrder ? inventoryService.getReceiptLocationCandidates(selectedOrder) : [];
  const handleVerifyScan = (text: string) => {
    const scanned = parseShelfQr(text);
    if (!scanned) {
      setVerify({ phase: 'invalid' });
      return;
    }
    // 品番に登録済みの入庫場所があれば、そのどれかの棚なら入庫できる(読み込んだ棚が入庫先になる)。登録が無ければ入力値と照合する
    const { ok, destination } = judgeScannedShelf(
      scanned,
      { warehouse: receiptFormData.warehouse, location: receiptFormData.location },
      registeredLocations
    );
    if (!ok) {
      setVerify({ phase: 'mismatch', scanned });
      return;
    }
    setVerify(null);
    setReceiptFormData(prev => ({ ...prev, warehouse: destination.warehouse, location: destination.location }));
    void executeReceipt(parseInt(receiptFormData.received_quantity, 10), destination);
  };

  const executeReceipt = async (receivedQuantity: number, destination?: { warehouse: string; location: string }) => {
    if (!selectedOrder) return;
    // 連打や完了表示中の再送信で二重に入庫しないよう、処理が終わるまで送信を受け付けない
    if (receiptSubmittingRef.current) return;
    receiptSubmittingRef.current = true;
    const location = (destination ? destination.location : receiptFormData.location).trim();
    const warehouse = (destination ? destination.warehouse : receiptFormData.warehouse).trim();
    const registerDefaultLocation = await confirmRegisterDefaultLocation(selectedOrder, location);
    if (registerDefaultLocation === null) {
      // 確認を閉じた場合は入庫しない
      receiptSubmittingRef.current = false;
      return;
    }

    try {
      const result = await inventoryService.receivePurchaseOrder({
        purchase_order_id: selectedOrder.id,
        received_quantity: receivedQuantity,
        register_default_location: registerDefaultLocation,
        location,
        warehouse,
        purpose: receiptFormData.purpose,
      });
      setFormSuccess(`発注 ${result.order_number} の入庫処理が正常に完了しました。${result.default_location_registered ? `デフォルト入庫棚番に「${location}」を登録しました。` : ''}`);
      scheduleClose(() => {
        closeReceiptForm();
        fetchPurchaseOrders(); // Refresh data
      }, 1500);
    } catch (err) {
      receiptSubmittingRef.current = false;
      console.error('Error submitting purchase receipt:', err);
      setFormError(err instanceof ApiError ? err.message : '入庫処理中に通信エラーが発生しました。');
    }
  };

  const loadReceipts = useCallback(async (order: PurchaseOrderRow) => {
    setFixLoading(true);
    try {
      const list = await inventoryService.getReceiptsForOrder(order.id);
      setReceipts(list);
      setFixQuantities(Object.fromEntries(list.map(r => [r.id, String(r.received_quantity)])));
    } catch (err) {
      setFixError(errorMessage(err));
    } finally {
      setFixLoading(false);
    }
  }, []);

  const openFixForm = (order: PurchaseOrderRow) => {
    setFixOrder(order);
    setReceipts([]);
    setFixError('');
    setFixSuccess('');
    loadReceipts(order);
  };

  const closeFixForm = () => {
    setFixOrder(null);
    fetchPurchaseOrders(); // 修正・取消を一覧へ反映する
  };

  const handleAdjustReceipt = async (receipt: ReceiptRecord) => {
    const quantity = parseInt(fixQuantities[receipt.id] ?? '', 10);
    if (isNaN(quantity) || quantity <= 0) {
      setFixError('入庫数量は正の整数を入力してください。取り消す場合は「取消」を押してください。');
      return;
    }
    if (quantity === receipt.received_quantity) {
      setFixError('数量が変更されていません。');
      return;
    }
    setFixError('');
    setFixSuccess('');
    setFixLoading(true);
    try {
      const result = await inventoryService.adjustReceiptQuantity(receipt.id, quantity);
      setFixSuccess(result.message);
      if (fixOrder) {
        // 入庫済数量が変わるため、発注の最新の値を取り直す
        await loadReceipts(fixOrder);
        await refreshFixOrder(fixOrder.id);
      }
    } catch (err) {
      setFixError(err instanceof ApiError ? err.message : '入庫数量の修正中に通信エラーが発生しました。');
      setFixLoading(false);
    }
  };

  const handleCancelReceipt = async (receipt: ReceiptRecord) => {
    if (!window.confirm(`入庫数 ${receipt.received_quantity} の入庫を取り消します。在庫も同じ数だけ減ります。よろしいですか？`)) return;
    setFixError('');
    setFixSuccess('');
    setFixLoading(true);
    try {
      const result = await inventoryService.cancelReceipt(receipt.id);
      setFixSuccess(result.message);
      if (fixOrder) {
        await loadReceipts(fixOrder);
        await refreshFixOrder(fixOrder.id);
      }
    } catch (err) {
      setFixError(err instanceof ApiError ? err.message : '入庫の取り消し中に通信エラーが発生しました。');
      setFixLoading(false);
    }
  };

  // 修正画面に出している発注の最新状態を取得して差し替える
  const refreshFixOrder = async (orderId: string) => {
    try {
      const response = await authFetch(`/api/inventory/purchase-orders/${orderId}/`);
      if (response.ok) setFixOrder(await response.json());
    } catch (err) {
      console.error('Error refreshing purchase order:', err);
    }
  };

  const formatDate = (dateString: CellValue) => {
    if (!dateString) return 'N/A';
    return new Date(String(dateString)).toLocaleDateString('ja-JP');
  };

  const columns = useScreenColumns(GOODS_RECEIPT_MOBILE_DATA_TYPE, GOODS_RECEIPT_MOBILE_COLUMNS);
  const dateColumn = columns.find(c => c.name === 'expected_arrival');
  // 予定日(右上)以外の先頭の項目を、左上の見出しにする
  const [headingColumn, ...bodyColumns] = columns.filter(c => c.name !== 'expected_arrival');
  const fieldValue = (order: PurchaseOrderRow, name: string): string => {
    if (name === 'product_name') return String(order.product_name || order.item || 'N/A');
    if (name === 'remaining_quantity') return `${remainingOf(order)} / ${order.quantity}`;
    if (name === 'purpose') return String(order.purpose || '汎用');
    return String((order as unknown as Record<string, CellValue>)[name] || 'N/A');
  };

  const renderOrderList = () => {
    if (isLoading) return <div className="text-center p-3">検索中...</div>;
    if (error) return <div className="alert alert-danger">{error}</div>;
    if (purchaseOrders.length === 0) return <div className="text-center p-3">該当する入庫予定がありません。</div>;

    return (
      <div className="list-group">
        {purchaseOrders.map(order => (
          <div key={order.id} className="list-group-item list-group-item-action">
            <div className="d-flex w-100 justify-content-between">
              {headingColumn && <h5 className="mb-1">{headingText(headingColumn, fieldValue(order, headingColumn.name))}</h5>}
              {dateColumn && <small className="ms-auto">{dateColumn.title}: {formatDate(order.expected_arrival as CellValue)}</small>}
            </div>
            {bodyColumns.map(c => (
              <p key={c.name} className="mb-1">{c.title}: {fieldValue(order, c.name)}</p>
            ))}
            <div className="mt-2 d-flex gap-2 align-items-center">
              <button
                className="btn btn-primary btn-sm"
                onClick={() => openReceiptForm(order)}
                disabled={remainingOf(order) <= 0}
              >
                入庫処理
              </button>
              {(order.received_quantity ?? 0) > 0 && (
                <button className="btn btn-outline-secondary btn-sm" onClick={() => openFixForm(order)}>
                  入庫数の修正・取消
                </button>
              )}
              {remainingOf(order) <= 0 && <span className="badge bg-success">入庫済み</span>}
            </div>
          </div>
        ))}
      </div>
    );
  };

  const renderFixForm = () => {
    if (!fixOrder) return null;
    return (
      <div className="mobile-receipt-modal-overlay">
        <div className="mobile-receipt-modal-content">
          <div className="d-flex justify-content-between align-items-center">
            <h4>入庫数の修正・取消</h4>
            <button onClick={closeFixForm} className="btn-close" aria-label="閉じる"></button>
          </div>
          <hr />
          <p className="mb-1"><strong>発注番号:</strong> {fixOrder.order_number}</p>
          <p className="mb-1"><strong>品名:</strong> {fixOrder.product_name || fixOrder.item}</p>
          <p><strong>入庫済 / 発注数量:</strong> {fixOrder.received_quantity ?? 0} / {fixOrder.quantity}</p>
          {fixLoading && receipts.length === 0 && <div className="text-center p-2">読み込み中...</div>}
          {!fixLoading && receipts.length === 0 && <div className="text-muted mb-3">入庫実績がありません。</div>}
          {receipts.map(r => (
            <div key={r.id} className="border rounded p-2 mb-2">
              <div className="small text-secondary mb-1">
                {new Date(r.received_date).toLocaleString('ja-JP')}
                {r.warehouse ? ` / ${r.warehouse}` : ''}{r.location ? ` / ${r.location}` : ''}
              </div>
              <div className="input-group">
                <input
                  type="number"
                  className="form-control text-end"
                  min="1"
                  value={fixQuantities[r.id] ?? ''}
                  onChange={(e) => setFixQuantities(prev => ({ ...prev, [r.id]: e.target.value }))}
                  disabled={fixLoading}
                  aria-label="入庫数量"
                />
                <button type="button" className="btn btn-primary" onClick={() => handleAdjustReceipt(r)} disabled={fixLoading}>数量を修正</button>
                <button type="button" className="btn btn-outline-danger" onClick={() => handleCancelReceipt(r)} disabled={fixLoading}>取消</button>
              </div>
            </div>
          ))}
          {fixError && <div className="alert alert-danger">{fixError}</div>}
          {fixSuccess && <div className="alert alert-success">{fixSuccess}</div>}
          <div className="d-grid mt-3"><button type="button" className="btn btn-secondary" onClick={closeFixForm}>閉じる</button></div>
        </div>
      </div>
    );
  };

  const renderReceiptForm = () => {
    if (!selectedOrder) return null;

    return (
      <div className="mobile-receipt-modal-overlay">
        <div className="mobile-receipt-modal-content">
          <div className="d-flex justify-content-between align-items-center">
            <h4>入庫処理</h4>
            <button onClick={closeReceiptForm} className="btn-close"></button>
          </div>
          <hr />
          <form onSubmit={handleReceiptSubmit}>
            <p><strong>発注番号:</strong> {selectedOrder.order_number}</p>
            <p><strong>品名:</strong> {selectedOrder.product_name || selectedOrder.item}</p>
            <p><strong>残数量:</strong> {remainingOf(selectedOrder)}</p>
            <div className="mb-3"><label htmlFor="received_quantity" className="form-label">入庫数量</label><input type="number" id="received_quantity" name="received_quantity" value={receiptFormData.received_quantity} onChange={handleReceiptFormChange} className="form-control text-end" required min="1" max={remainingOf(selectedOrder)} /></div>
            <div className="mb-3">
              <label htmlFor="warehouse" className="form-label">入庫倉庫</label>
              <div className="input-group">
                <input type="text" id="warehouse" name="warehouse" value={receiptFormData.warehouse} onChange={handleReceiptFormChange} className="form-control" placeholder="倉庫" />
                <button className="btn btn-outline-secondary" type="button" onClick={() => startCameraScan((value: string) => setReceiptFormData(prev => inventoryService.applyReceiptFormChange(prev, 'warehouse', value, selectedOrder)), 'field')} title="カメラでスキャン" aria-label="カメラでスキャン"><CameraIcon /></button>
              </div>
            </div>
            <div className="mb-3">
              <label htmlFor="location" className="form-label">入庫棚番</label>
              <div className="input-group">
                <input type="text" id="location" name="location" value={receiptFormData.location} onChange={handleReceiptFormChange} className="form-control" placeholder="棚番" />
                <button className="btn btn-outline-secondary" type="button" onClick={() => startCameraScan((value: string) => setReceiptFormData(prev => applyShelfInput(prev, 'location', value, 'location', 'warehouse')), 'field')} title="カメラでスキャン" aria-label="カメラでスキャン"><CameraIcon /></button>
              </div>
            </div>
            <div className="mb-3">
              <label htmlFor="purpose" className="form-label">用途</label>
              <select id="purpose" className="form-select" value={receiptFormData.purpose} onChange={(e) => setReceiptFormData(prev => ({ ...prev, purpose: e.target.value }))}>
                <option value="">汎用（用途の指定なし）</option>
                {stockPurposes.map(p => (<option key={p.code} value={p.code}>{p.code} - {p.name}</option>))}
              </select>
            </div>
            {selectedOrder && (
              <ReceiptLocationChips
                candidates={inventoryService.getReceiptLocationCandidates(selectedOrder)}
                warehouse={receiptFormData.warehouse}
                location={receiptFormData.location}
                onSelect={c => setReceiptFormData(prev => ({ ...prev, warehouse: c.warehouse || prev.warehouse, location: c.location }))}
              />
            )}
            <div className="mb-3">
              <ReceiptLocationMap
                warehouse={receiptFormData.warehouse}
                location={receiptFormData.location}
                candidates={selectedOrder ? inventoryService.getReceiptLocationCandidates(selectedOrder) : []}
                cellSize={24}
              />
            </div>
            {verify && (
              <div className={`alert ${verify.phase === 'ask' ? 'alert-info' : 'alert-warning'}`} role="alert">
                {verify.phase === 'ask' && <p className="mb-2">{registeredLocations.length > 0 ? `入庫先の棚のQRを読み込んでください。（登録済み: ${registeredLocations.map(c => `${c.warehouse ? `${c.warehouse} / ` : ''}${c.location}`).join('、')}）` : `入庫先の棚のQRを読み込んでください。（倉庫: ${receiptFormData.warehouse.trim() || '指定なし'} / 棚番: ${receiptFormData.location.trim() || '指定なし'}）`}</p>}
                {verify.phase === 'invalid' && <p className="mb-2">棚のQRではありません。もう一度読み込んでください。</p>}
                {verify.phase === 'mismatch' && verify.scanned && (
                  <p className="mb-2">
                    読み込んだ棚（{verify.scanned.warehouse ? `${verify.scanned.warehouse} / ` : ''}{verify.scanned.shelf}）が、{registeredLocations.length > 0 ? `この品番の登録済みの入庫場所（${registeredLocations.map(c => `${c.warehouse ? `${c.warehouse} / ` : ''}${c.location}`).join('、')}）` : `入力されている入庫先（${receiptFormData.warehouse.trim() ? `${receiptFormData.warehouse.trim()} / ` : ''}${receiptFormData.location.trim() || '棚番なし'}）`}と違います。
                    {checkMode === 'strict' && ' この棚には入庫できません。'}
                  </p>
                )}
                <div className="d-grid gap-2">
                  <button type="button" className="btn btn-primary" onClick={() => startCameraScan(handleVerifyScan, 'field')}>
                    <CameraIcon /> {verify.phase === 'ask' ? '棚のQRを読み込む' : '読み込み直す'}
                  </button>
                  {checkMode === 'warn' && verify.phase !== 'ask' && (
                    <button type="button" className="btn btn-outline-danger" onClick={() => { setVerify(null); void executeReceipt(parseInt(receiptFormData.received_quantity, 10)); }}>
                      違う棚だがそのまま入庫する
                    </button>
                  )}
                  <button type="button" className="btn btn-outline-secondary" onClick={() => setVerify(null)}>戻る</button>
                </div>
              </div>
            )}
            {formError && <div className="alert alert-danger">{formError}</div>}
            {formSuccess && <div className="alert alert-success">{formSuccess}</div>}
            <div className="d-grid gap-2 mt-4"><button type="submit" disabled={!!verify} className="btn btn-primary">入庫実行</button><button type="button" className="btn btn-secondary" onClick={closeReceiptForm}>キャンセル</button></div>
          </form>
        </div>
      </div>
    );
  };

  return (
    <div className="mobile-goods-receipt-page">
      <h2 className="page-title">入庫処理</h2>
      <div className="mb-3">
        <div className="input-group">
          <input type="search" className="form-control" placeholder="発注番号などで検索..." value={searchTerm} onChange={(e) => { setSearchTerm(e.target.value); setCurrentPage(1); }} onKeyDown={(e) => {
            // バーコードリーダー(Enter送信)の読取: QRコードアクションに一致すれば実行
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            const text = e.currentTarget.value.trim();
            if (!text) return;
            e.preventDefault();
            handleQrCodeResult(text, setSearchTerm);
          }} />
          <button className="btn btn-outline-secondary" type="button" onClick={() => startCameraScan((value: string) => { setSearchTerm(value); setCurrentPage(1); })} title="カメラでスキャン" aria-label="カメラでスキャン"><CameraIcon /></button>
        </div>
        <div className="btn-group w-100 mt-2" role="group" aria-label="表示対象">
          <button type="button" className={`btn btn-sm ${listMode === 'all' ? 'btn-primary' : 'btn-outline-primary'}`} onClick={() => { localStorage.setItem('mobileGoodsReceipt.listMode', 'all'); setListMode('all'); setCurrentPage(1); }}>全件</button>
          <button type="button" className={`btn btn-sm ${listMode === 'receivable' ? 'btn-primary' : 'btn-outline-primary'}`} onClick={() => { localStorage.setItem('mobileGoodsReceipt.listMode', 'receivable'); setListMode('receivable'); setCurrentPage(1); }}>未入庫</button>
        </div>
        <div className="row g-2 mt-1">
          <div className="col-6">
            <label htmlFor="receipt-date-from" className="form-label small mb-0">入荷予定日(開始)</label>
            <input type="date" id="receipt-date-from" className="form-control form-control-sm" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setCurrentPage(1); }} />
          </div>
          <div className="col-6">
            <label htmlFor="receipt-date-to" className="form-label small mb-0">入荷予定日(終了)</label>
            <input type="date" id="receipt-date-to" className="form-control form-control-sm" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setCurrentPage(1); }} />
          </div>
        </div>
      </div>
      {renderOrderList()}
      {totalPages > 1 && (
        <div className="d-flex justify-content-center align-items-center my-3">
          <button type="button" className="btn btn-outline-primary btn-sm" onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage <= 1 || isLoading}>← 前へ</button>
          <span className="mx-3 small text-secondary">{currentPage} / {totalPages} （全 {totalCount} 件）</span>
          <button type="button" className="btn btn-outline-primary btn-sm" onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage >= totalPages || isLoading}>次へ →</button>
        </div>
      )}
      {renderReceiptForm()}
      {renderFixForm()}

      {/* デフォルト入庫棚番の登録確認 */}
      {defaultLocationConfirm && (
        <div className="mobile-receipt-modal-overlay" style={{ zIndex: 1100 }} role="dialog" aria-modal="true">
          <div className="mobile-receipt-modal-content">
            <h5 className="mb-3">デフォルト入庫棚番の登録</h5>
            <p className="mb-2">品番「{defaultLocationConfirm.partNumber}」のデフォルト入庫棚番が未登録です。</p>
            <p className="mb-0">今回の棚番「<strong>{defaultLocationConfirm.location}</strong>」をデフォルト入庫棚番として登録しますか？</p>
            <div className="d-grid gap-2 mt-4">
              <button type="button" className="btn btn-primary" onClick={() => answerRegisterDefaultLocation(true)}>登録して入庫</button>
              <button type="button" className="btn btn-secondary" onClick={() => answerRegisterDefaultLocation(false)}>登録しないで入庫</button>
              <button type="button" className="btn btn-outline-secondary" onClick={() => answerRegisterDefaultLocation(null)}>入庫をやめる</button>
            </div>
          </div>
        </div>
      )}

      {/* Camera View */}
      {cameraState.isOpen && (
        <QrScannerOverlay videoRef={videoRef} onClose={stopCameraScan} mode={scanMode} onModeChange={setScanMode} />
      )}
    </div>
  );
};

// 予定日フィルタの初期値(管理者設定。入庫・出庫共通)の取得を待ってから画面を描画する
const MobileGoodsReceiptPage = () => {
  const dateDefaults = useScheduleDateDefaults();
  if (!dateDefaults) return <div className="p-4 text-center text-muted">読み込み中...</div>;
  return <MobileGoodsReceiptPageContent dateDefaults={dateDefaults} />;
};

export default MobileGoodsReceiptPage;