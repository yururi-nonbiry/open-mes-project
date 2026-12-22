import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Modal } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import inventoryService from '../services/inventoryService';
import { ApiError, describeError } from '../utils/api';
import terminologyService from '../services/terminologyService';
import { TERM_DEFAULTS, getTerms, setTerms } from '../utils/terms';
import type { TermKey, Terms } from '../utils/terms';
import scheduleDateDefaultsService, { offsetToDate } from '../services/scheduleDateDefaultsService';
import pickingSearchFieldsService, { PICKING_SEARCH_FIELDS } from '../services/pickingSearchFieldsService';
import type { PickingSearchField } from '../services/pickingSearchFieldsService';
import childPlanModeService, { CHILD_PLAN_MODES } from '../services/childPlanModeService';
import type { ChildPlanMode } from '../services/childPlanModeService';
import receiptLocationCheckService, { RECEIPT_LOCATION_CHECK_MODES } from '../services/receiptLocationCheckService';
import type { ReceiptLocationCheckMode } from '../services/receiptLocationCheckService';
import { WORKFLOW_TRACKS } from '../config/navigationConfig';
import { NavIcon } from '../components/NavIcon';
import {
  FlowVisibility,
  FlowTrackId,
  WorkflowFeatureSettings,
  getWorkflowFeatureSettings,
  saveWorkflowFeatureSettings,
  loadWorkflowFeatureSettings,
  DEFAULT_WORKFLOW_FEATURE_SETTINGS,
} from '../services/workflowFeatureService';

const VISIBILITY_OPTIONS: { value: FlowVisibility; label: string; icon: string; description: string }[] = [
  {
    value: 'visible',
    label: '表示',
    icon: 'check-circle',
    description: '通常通りカラー表示され、ナビゲーションや各リンクが利用できます。',
  },
  {
    value: 'grayed',
    label: 'グレーアウト',
    icon: 'info',
    description: '半透明・グレースケールで表示され、休止中バッジが表示されます。',
  },
  {
    value: 'hidden',
    label: '非表示',
    icon: 'x-circle',
    description: 'トップページの全体業務フロー一覧から完全に非表示にします。',
  },
];

// 呼び方を変えられる用語(label は変更前の語)
const TERM_FIELDS: { key: TermKey; label: string }[] = (Object.keys(TERM_DEFAULTS) as TermKey[]).map((key) => ({ key, label: TERM_DEFAULTS[key] }));

const SAVING_TEXT = '設定を保存しています。このままお待ちください。';

const UnsavedBadge: React.FC = () => <span className="badge text-bg-warning ms-2">未保存</span>;

const FeatureSettings: React.FC = () => {
  const [settings, setSettings] = useState<WorkflowFeatureSettings>(getWorkflowFeatureSettings);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);
  // サーバーに保存されている値。画面の値との違いが「未保存の変更」(読み込みが終わるまでは null)
  const [savedSettings, setSavedSettings] = useState<WorkflowFeatureSettings | null>(null);
  // 保存中に出すモーダルの文言(null なら保存していない)
  const [savingText, setSavingText] = useState<string | null>(null);

  // 入庫時のデフォルト棚番登録の確認(サーバー側に保存。全端末・全ユーザーに適用)
  const [confirmDefaultLocation, setConfirmDefaultLocation] = useState<boolean | null>(null);
  const [mergePlans, setMergePlans] = useState<boolean | null>(null);
  const [childPlanMode, setChildPlanMode] = useState<ChildPlanMode | null>(null);
  const [receiptCheckMode, setReceiptCheckMode] = useState<ReceiptLocationCheckMode | null>(null);
  const [receiptCheckMessage, setReceiptCheckMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);
  const [childPlanModeMessage, setChildPlanModeMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);
  const [optionMessage, setOptionMessage] = useState<{ type: 'success' | 'danger'; text: string; target: 'location' | 'merge' } | null>(null);

  // 入庫・出庫の予定日フィルタの初期値(今日からの相対日数。空欄=指定なし。サーバー側に保存)
  const [dateFromOffset, setDateFromOffset] = useState('');
  const [dateToOffset, setDateToOffset] = useState('');
  const [savedDateOffsets, setSavedDateOffsets] = useState<{ from: number | null; to: number | null } | null>(null);
  const dateDefaultsLoaded = savedDateOffsets !== null;
  const [dateDefaultsMessage, setDateDefaultsMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);

  useEffect(() => {
    scheduleDateDefaultsService.getOffsets().then((o) => {
      setDateFromOffset(o.schedule_date_from_offset_days === null ? '' : String(o.schedule_date_from_offset_days));
      setDateToOffset(o.schedule_date_to_offset_days === null ? '' : String(o.schedule_date_to_offset_days));
      setSavedDateOffsets({ from: o.schedule_date_from_offset_days, to: o.schedule_date_to_offset_days });
    });
  }, []);

  const parseOffset = (value: string): number | null | undefined => {
    if (value.trim() === '') return null;
    const n = Number(value);
    return Number.isInteger(n) ? n : undefined; // undefined = 不正
  };

  const handleSaveDateDefaults = async () => {
    setDateDefaultsMessage(null);
    const from = parseOffset(dateFromOffset);
    const to = parseOffset(dateToOffset);
    if (from === undefined || to === undefined) {
      setDateDefaultsMessage({ type: 'danger', text: '相対日数は整数で入力してください（空欄は指定なし）。' });
      return;
    }
    setSavingText(SAVING_TEXT);
    try {
      await scheduleDateDefaultsService.updateOffsets({
        schedule_date_from_offset_days: from,
        schedule_date_to_offset_days: to,
      });
      setSavedDateOffsets({ from, to });
      setDateDefaultsMessage({ type: 'success', text: '予定日の初期値を保存しました。次に画面を開いたときから反映されます。' });
    } catch (err) {
      setDateDefaultsMessage({
        type: 'danger',
        text: err instanceof ApiError ? err.message : '設定の保存中に通信エラーが発生しました。',
      });
    } finally {
      setSavingText(null);
    }
  };

  // 不正な値(undefined)も「変更あり」にして、保存時の入力チェックを表示できるようにする
  const dateFromChanged = savedDateOffsets !== null && parseOffset(dateFromOffset) !== savedDateOffsets.from;
  const dateToChanged = savedDateOffsets !== null && parseOffset(dateToOffset) !== savedDateOffsets.to;

  const datePreview = (value: string) => {
    const n = parseOffset(value);
    if (n === undefined) return '（整数で入力）';
    return n === null ? '指定なし' : `今日の日付で ${offsetToDate(n)}`;
  };

  // スマホのピッキング画面のキーワード検索の対象項目(サーバー側に保存)
  const [searchFields, setSearchFields] = useState<PickingSearchField[] | null>(null);
  const [savedSearchFields, setSavedSearchFields] = useState<PickingSearchField[] | null>(null);
  const [searchFieldsMessage, setSearchFieldsMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);

  useEffect(() => {
    pickingSearchFieldsService.get().then((fields) => {
      setSearchFields(fields);
      setSavedSearchFields(fields);
    });
  }, []);

  const toggleSearchField = (key: PickingSearchField, checked: boolean) => {
    setSearchFields((prev) => (prev ? (checked ? [...prev, key] : prev.filter((k) => k !== key)) : prev));
  };

  const handleSaveSearchFields = async () => {
    if (!searchFields) return;
    setSearchFieldsMessage(null);
    setSavingText(SAVING_TEXT);
    try {
      const saved = await pickingSearchFieldsService.update(searchFields);
      setSearchFields(saved.fields);
      setSavedSearchFields(saved.fields);
      setSearchFieldsMessage({ type: 'success', text: '検索対象を保存しました。次に画面を開いたときから反映されます。' });
    } catch (err) {
      setSearchFieldsMessage({
        type: 'danger',
        text: err instanceof ApiError ? err.message : '設定の保存中に通信エラーが発生しました。',
      });
    } finally {
      setSavingText(null);
    }
  };

  // 選んだ順は問わず、項目ごとのチェックの有無で比べる
  const isSearchFieldChanged = (key: PickingSearchField) =>
    savedSearchFields !== null && !!searchFields?.includes(key) !== savedSearchFields.includes(key);
  const searchFieldsChanged = PICKING_SEARCH_FIELDS.some(({ key }) => isSearchFieldChanged(key));

  // 画面・メッセージでの用語の呼び方(サーバー側に保存)
  const [termInputs, setTermInputs] = useState<Terms>(getTerms);
  const [savedTerms, setSavedTerms] = useState<Terms>(getTerms);
  const isTermChanged = (key: TermKey) => termInputs[key].trim() !== savedTerms[key];
  const termsChanged = TERM_FIELDS.some(({ key }) => isTermChanged(key));
  const [termMessage, setTermMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);

  const handleSaveTerms = async () => {
    setTermMessage(null);
    const payload = {} as Terms;
    for (const { key, label } of TERM_FIELDS) {
      const value = termInputs[key].trim();
      if (!value || value.length > 10) {
        setTermMessage({ type: 'danger', text: `「${label}」の呼び方は1〜10文字で入力してください。` });
        return;
      }
      payload[key] = value;
    }
    setSavingText(SAVING_TEXT);
    try {
      const saved = await terminologyService.update(payload);
      // alert は画面の更新を止めるため、先にモーダルを閉じて描画させる
      flushSync(() => setSavingText(null));
      await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      window.alert('用語の呼び方を保存しました。画面を更新します。');
      setTermInputs(saved);
      setSavedTerms(saved);
      setTerms(saved); // 変更があれば画面全体が描き直される
    } catch (err) {
      setTermMessage({
        type: 'danger',
        text: err instanceof ApiError ? err.message : '設定の保存中に通信エラーが発生しました。',
      });
    } finally {
      setSavingText(null);
    }
  };

  useEffect(() => {
    inventoryService.getFeatureOptions().then((o) => {
      setConfirmDefaultLocation(o.confirm_register_default_location);
      setMergePlans(o.merge_plans_on_allocation);
    });
  }, []);

  const handleConfirmDefaultLocationChange = async (enabled: boolean) => {
    setOptionMessage(null);
    setSavingText(SAVING_TEXT);
    try {
      const result = await inventoryService.updateFeatureOptions({ confirm_register_default_location: enabled });
      setConfirmDefaultLocation(result.confirm_register_default_location);
      setOptionMessage({
        target: 'location',
        type: 'success',
        text: `入庫時のデフォルト棚番登録の確認を${enabled ? 'ON' : 'OFF'}にしました。`,
      });
    } catch (err) {
      setOptionMessage({
        target: 'location',
        type: 'danger',
        text: err instanceof ApiError ? err.message : '設定の保存中に通信エラーが発生しました。',
      });
    } finally {
      setSavingText(null);
    }
  };

  useEffect(() => {
    childPlanModeService.get().then(setChildPlanMode);
  }, []);

  useEffect(() => {
    receiptLocationCheckService.get().then(setReceiptCheckMode);
  }, []);

  const handleReceiptCheckChange = async (mode: ReceiptLocationCheckMode) => {
    setReceiptCheckMessage(null);
    setSavingText(SAVING_TEXT);
    try {
      const result = await receiptLocationCheckService.update(mode);
      setReceiptCheckMode(result.mode);
      const label = RECEIPT_LOCATION_CHECK_MODES.find((m) => m.value === result.mode)?.label ?? result.mode;
      setReceiptCheckMessage({ type: 'success', text: `スマホ入庫後の処理を「${label}」にしました。` });
    } catch (err) {
      setReceiptCheckMessage({
        type: 'danger',
        text: err instanceof ApiError ? err.message : '設定の保存中に通信エラーが発生しました。',
      });
    } finally {
      setSavingText(null);
    }
  };

  const handleChildPlanModeChange = async (mode: ChildPlanMode) => {
    setChildPlanModeMessage(null);
    setSavingText('設定を保存しています。未着手の既存計画を変更するため、計画が多いと時間がかかります。このままお待ちください。');
    try {
      const result = await childPlanModeService.update(mode);
      setChildPlanMode(result.mode);
      const label = CHILD_PLAN_MODES.find((m) => m.value === result.mode)?.label ?? result.mode;
      const converted = result.converted_plan_count ?? 0;
      setChildPlanModeMessage({
        type: 'success',
        text: `中間品の小計画の扱いを「${label}」にしました。` +
          (result.mode === 'expand'
            ? `未着手の既存計画 ${converted} 件を、小計画を作らない構成に変更しました。`
            : '新しく作る計画から適用されます。'),
      });
    } catch (err) {
      setChildPlanModeMessage({
        type: 'danger',
        text: err instanceof ApiError ? err.message : '設定の保存中に通信エラーが発生しました。',
      });
    } finally {
      setSavingText(null);
    }
  };

  const handleMergePlansChange = async (enabled: boolean) => {
    setOptionMessage(null);
    setSavingText(SAVING_TEXT);
    try {
      const result = await inventoryService.updateFeatureOptions({ merge_plans_on_allocation: enabled });
      setMergePlans(result.merge_plans_on_allocation);
      setOptionMessage({
        target: 'merge',
        type: 'success',
        text: `生産計画の引当時の統合確認を${enabled ? 'ON' : 'OFF'}にしました。`,
      });
    } catch (err) {
      setOptionMessage({
        target: 'merge',
        type: 'danger',
        text: err instanceof ApiError ? err.message : '設定の保存中に通信エラーが発生しました。',
      });
    } finally {
      setSavingText(null);
    }
  };

  const handleVisibilityChange = (trackId: FlowTrackId, value: FlowVisibility) => {
    setSettings((prev) => ({
      ...prev,
      [trackId]: value,
    }));
    setSaveMessage(null);
  };

  // 業務フローの表示設定はサーバーに保存し、全ユーザー・全端末で共通にする
  useEffect(() => {
    loadWorkflowFeatureSettings().then((loaded) => {
      setSettings(loaded);
      setSavedSettings(loaded);
    });
  }, []);

  const isFlowChanged = (trackId: FlowTrackId) =>
    savedSettings !== null && settings[trackId] !== savedSettings[trackId];
  const flowsChanged = WORKFLOW_TRACKS.some((track) => isFlowChanged(track.id as FlowTrackId));

  const saveFlows = async (next: WorkflowFeatureSettings, successText: string) => {
    setSaveMessage(null);
    setSavingText(SAVING_TEXT);
    try {
      await saveWorkflowFeatureSettings(next);
      setSavedSettings(next);
      setSaveMessage({ type: 'success', text: successText });
    } catch (err) {
      setSaveMessage({ type: 'danger', text: describeError(err) });
    } finally {
      setSavingText(null);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveFlows(settings, '有効機能設定を保存しました。トップページの全体業務フローに反映されています。');
  };

  const handleReset = async () => {
    if (window.confirm('すべてのフローを表示（初期設定）に戻しますか？')) {
      setSettings({ ...DEFAULT_WORKFLOW_FEATURE_SETTINGS });
      await saveFlows({ ...DEFAULT_WORKFLOW_FEATURE_SETTINGS }, '設定を初期状態（すべて表示）に戻しました。');
    }
  };

  return (
    <div className="goods-receipt-page">
      <div className="feature-settings-container">
        <div className="feature-settings-intro card shadow-sm mb-4">
          <div className="card-body">
            <div className="d-flex align-items-center gap-3">
              <span className="feature-settings-icon-badge">
                <NavIcon name="settings" size={28} />
              </span>
              <div>
                <h4 className="card-title mb-1 fw-bold">有効機能設定（全体業務フロー）</h4>
                <p className="card-text text-muted mb-0">
                  トップページに表示する全体業務フロー（フロー①〜③）の表示状態を「表示」「グレーアウト」「非表示」から切り替えられます。工場の運用に合わせて不要なフローを休止・非表示にしてください。
                </p>
              </div>
            </div>
          </div>
        </div>

        {saveMessage && (
          <div className={`alert alert-${saveMessage.type} d-flex align-items-center justify-content-between mb-4`} role="alert">
            <div className="d-flex align-items-center gap-2">
              <NavIcon name={saveMessage.type === 'success' ? 'check-circle' : 'x-circle'} size={18} />
              <span>{saveMessage.text}</span>
            </div>
            {saveMessage.type === 'success' && (
              <Link to="/" className="btn btn-sm btn-outline-success fw-bold">
                トップページで確認 →
              </Link>
            )}
          </div>
        )}

        <div className="card shadow-sm mb-4">
          <div className="card-body">
            <h5 className="fw-bold mb-2">入庫時のデフォルト棚番登録の確認</h5>
            <p className="text-muted small mb-3">
              ONにすると、入庫時に品番のデフォルト入庫棚番が未登録の場合、入庫した棚番を登録するか確認します。
              この設定は保存ボタンを待たず、切り替えた時点でシステム全体（PC・スマホ）に反映されます。
            </p>
            <div className="form-check form-switch">
              <input
                className="form-check-input"
                type="checkbox"
                role="switch"
                id="confirm-default-location"
                checked={!!confirmDefaultLocation}
                disabled={confirmDefaultLocation === null}
                onChange={(e) => handleConfirmDefaultLocationChange(e.target.checked)}
              />
              <label className="form-check-label fw-bold" htmlFor="confirm-default-location">
                {confirmDefaultLocation ? 'ON（確認する）' : 'OFF（確認しない）'}
              </label>
            </div>
            {optionMessage?.target === 'location' && (
              <div className={`alert alert-${optionMessage.type} mt-3 mb-0 py-2`} role="alert">
                {optionMessage.text}
              </div>
            )}
          </div>
        </div>

        <div className="card shadow-sm mb-4">
          <div className="card-body">
            <h5 className="fw-bold mb-2">スマホ入庫後の処理</h5>
            <p className="text-muted small mb-3">
              スマホの入庫画面で「入庫実行」を押した後に、棚のQRで入庫先を確認するかを選びます。
            </p>
            {RECEIPT_LOCATION_CHECK_MODES.map((m) => (
              <div className="form-check mb-2" key={m.value}>
                <input
                  className="form-check-input"
                  type="radio"
                  name="receipt-location-check"
                  id={`receipt-location-check-${m.value}`}
                  checked={receiptCheckMode === m.value}
                  disabled={receiptCheckMode === null}
                  onChange={() => handleReceiptCheckChange(m.value)}
                />
                <label className="form-check-label" htmlFor={`receipt-location-check-${m.value}`}>
                  <span className="fw-bold">{m.label}</span>
                  <span className="d-block text-muted small">{m.description}</span>
                </label>
              </div>
            ))}
            {receiptCheckMessage && (
              <div className={`alert alert-${receiptCheckMessage.type} mt-3 mb-0 py-2`} role="alert">
                {receiptCheckMessage.text}
              </div>
            )}
          </div>
        </div>

        <div className="card shadow-sm mb-4">
          <div className="card-body">
            <h5 className="fw-bold mb-2">中間品の小計画</h5>
            <p className="text-muted small mb-3">
              生産計画で中間品を使うときに、中間品ごとの小計画（子計画）を作るかを選びます。
              この設定は新しく作る計画から適用されます。「小計画を作らない」に変えたときは、未着手の既存計画（部品の引当がなく、着手済みの小計画もないもの）も、小計画を中止して材料まで展開した構成に変わります。
            </p>
            {CHILD_PLAN_MODES.map((m) => (
              <div className="form-check mb-2" key={m.value}>
                <input
                  className="form-check-input"
                  type="radio"
                  name="child-plan-mode"
                  id={`child-plan-mode-${m.value}`}
                  checked={childPlanMode === m.value}
                  disabled={childPlanMode === null}
                  onChange={() => handleChildPlanModeChange(m.value)}
                />
                <label className="form-check-label" htmlFor={`child-plan-mode-${m.value}`}>
                  <span className="fw-bold">{m.label}</span>
                  <span className="d-block text-muted small">{m.description}</span>
                </label>
              </div>
            ))}
            {childPlanModeMessage && (
              <div className={`alert alert-${childPlanModeMessage.type} mt-3 mb-0 py-2`} role="alert">
                {childPlanModeMessage.text}
              </div>
            )}
          </div>
        </div>

        <div className="card shadow-sm mb-4">
          <div className="card-body">
            <h5 className="fw-bold mb-2">生産計画の引当時の統合確認</h5>
            <p className="text-muted small mb-3">
              ONにすると、生産計画で複数の計画を選んで部品引当するとき、同一品番の計画があれば
              「1つの計画にまとめるか」を確認します。まとめると、部品のピッキングと生産を統合した計画で一括して行えます
              （納期は最も早い計画のもの。完了数量は納期の早い元の計画から順に割り振られます）。
              この設定は切り替えた時点でシステム全体に反映されます。
            </p>
            <div className="form-check form-switch">
              <input
                className="form-check-input"
                type="checkbox"
                role="switch"
                id="merge-plans-on-allocation"
                checked={!!mergePlans}
                disabled={mergePlans === null}
                onChange={(e) => handleMergePlansChange(e.target.checked)}
              />
              <label className="form-check-label fw-bold" htmlFor="merge-plans-on-allocation">
                {mergePlans ? 'ON（確認する）' : 'OFF（確認しない）'}
              </label>
            </div>
            {optionMessage?.target === 'merge' && (
              <div className={`alert alert-${optionMessage.type} mt-3 mb-0 py-2`} role="alert">
                {optionMessage.text}
              </div>
            )}
          </div>
        </div>

        <div className="card shadow-sm mb-4">
          <div className="card-body">
            <h5 className="fw-bold mb-2">入庫・出庫の予定日の初期値</h5>
            <p className="text-muted small mb-3">
              入庫処理・出庫処理（PC・スマホ共通）で、予定日の検索期間にあらかじめ入れておく値を、今日からの相対日数で指定します
              （例: 開始 -7、終了 14 なら「7日前〜14日後」、0 は今日）。空欄にすると日付で絞り込みません。
              画面を開いたとき（および条件リセット時）の初期値で、利用者は画面上で変更できます。
              バーコード・QRで品番を検索した場合も、この期間が適用されたままになります。
            </p>
            <div className="row g-3 align-items-end">
              <div className="col-12 col-md-4">
                <label className="form-label fw-bold" htmlFor="schedule-date-from-offset">開始日（今日から何日後）</label>
                {dateFromChanged && <UnsavedBadge />}
                <input
                  type="number"
                  step="1"
                  className={`form-control ${dateFromChanged ? 'setting-unsaved' : ''}`}
                  id="schedule-date-from-offset"
                  value={dateFromOffset}
                  placeholder="指定なし"
                  disabled={!dateDefaultsLoaded}
                  onChange={(e) => setDateFromOffset(e.target.value)}
                />
                <div className="form-text">{datePreview(dateFromOffset)}</div>
              </div>
              <div className="col-12 col-md-4">
                <label className="form-label fw-bold" htmlFor="schedule-date-to-offset">終了日（今日から何日後）</label>
                {dateToChanged && <UnsavedBadge />}
                <input
                  type="number"
                  step="1"
                  className={`form-control ${dateToChanged ? 'setting-unsaved' : ''}`}
                  id="schedule-date-to-offset"
                  value={dateToOffset}
                  placeholder="指定なし"
                  disabled={!dateDefaultsLoaded}
                  onChange={(e) => setDateToOffset(e.target.value)}
                />
                <div className="form-text">{datePreview(dateToOffset)}</div>
              </div>
              <div className="col-12 col-md-4">
                <button
                  type="button"
                  className="btn btn-primary fw-bold"
                  disabled={!dateFromChanged && !dateToChanged}
                  onClick={handleSaveDateDefaults}
                >
                  初期値を保存
                </button>
              </div>
            </div>
            {dateDefaultsMessage && (
              <div className={`alert alert-${dateDefaultsMessage.type} mt-3 mb-0 py-2`} role="alert">
                {dateDefaultsMessage.text}
              </div>
            )}
          </div>
        </div>

        <div className="card shadow-sm mb-4">
          <div className="card-body">
            <h5 className="fw-bold mb-2">ピッキング画面のキーワード検索の対象</h5>
            <p className="text-muted small mb-3">
              スマホの順立て・ピッキング画面で、キーワード検索の対象にする項目を選びます。
              チェックを外した項目は検索にヒットしなくなります（すべて外すとキーワードでは絞り込めません）。
            </p>
            <div className="row g-2 mb-3">
              {PICKING_SEARCH_FIELDS.map(({ key, label }) => (
                <div className="col-6 col-md-3" key={key}>
                  <div className={`form-check ${isSearchFieldChanged(key) ? 'setting-unsaved' : ''}`}>
                    <input
                      className="form-check-input"
                      type="checkbox"
                      id={`picking-search-${key}`}
                      checked={!!searchFields?.includes(key)}
                      disabled={searchFields === null}
                      onChange={(e) => toggleSearchField(key, e.target.checked)}
                    />
                    <label className="form-check-label" htmlFor={`picking-search-${key}`}>{label}</label>
                    {isSearchFieldChanged(key) && <UnsavedBadge />}
                  </div>
                </div>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-primary fw-bold"
              disabled={!searchFieldsChanged}
              onClick={handleSaveSearchFields}
            >
              検索対象を保存
            </button>
            {searchFieldsMessage && (
              <div className={`alert alert-${searchFieldsMessage.type} mt-3 mb-0 py-2`} role="alert">
                {searchFieldsMessage.text}
              </div>
            )}
          </div>
        </div>

        <div className="card shadow-sm mb-4">
          <div className="card-body">
            <h5 className="fw-bold mb-2">用語の呼び方</h5>
            <p className="text-muted small mb-3">
              画面・説明書・メッセージで使う「部品」「ピッキング」「出庫」の呼び方を変更します（例: 部品 → 材料、ピッキング → 払出）。
              品番や品名などの登録データ、「入出庫」という総称は変わりません。保存するとシステム全体（PC・スマホ）に反映されます。
            </p>
            <div className="row g-3 align-items-end">
              {TERM_FIELDS.map(({ key, label }) => (
                <div className="col-12 col-md-3" key={key}>
                  <label className="form-label fw-bold" htmlFor={`term-${key}`}>「{label}」の呼び方</label>
                  {isTermChanged(key) && <UnsavedBadge />}
                  <input
                    type="text"
                    className={`form-control ${isTermChanged(key) ? 'setting-unsaved' : ''}`}
                    id={`term-${key}`}
                    maxLength={10}
                    value={termInputs[key]}
                    onChange={(e) => setTermInputs((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                </div>
              ))}
              <div className="col-12 col-md-3">
                <button
                  type="button"
                  className="btn btn-primary fw-bold"
                  disabled={!termsChanged}
                  onClick={handleSaveTerms}
                >
                  呼び方を保存
                </button>
              </div>
            </div>
            {termMessage && (
              <div className={`alert alert-${termMessage.type} mt-3 mb-0 py-2`} role="alert">
                {termMessage.text}
              </div>
            )}
          </div>
        </div>

        <form onSubmit={handleSave}>
          <div className="feature-flow-cards-list">
            {WORKFLOW_TRACKS.map((track) => {
              const currentVal = settings[track.id as FlowTrackId] || 'visible';
              return (
                <div
                  key={track.id}
                  className={`card shadow-sm mb-3 feature-flow-setting-card status-${currentVal} ${
                    isFlowChanged(track.id as FlowTrackId) ? 'is-unsaved' : ''
                  }`}
                  style={
                    {
                      '--card-accent': track.accentColor,
                      '--card-border': track.borderColor,
                    } as React.CSSProperties
                  }
                >
                  <div className="card-header d-flex align-items-center justify-content-between flex-wrap gap-2 py-3">
                    <div className="d-flex align-items-center gap-2">
                      <span
                        className="badge rounded-pill text-white fw-bold px-3 py-2"
                        style={{ backgroundColor: track.accentColor }}
                      >
                        {track.badge}
                      </span>
                      <h5 className="mb-0 fw-bold text-dark">{track.title}</h5>
                      <span className="text-muted small d-none d-md-inline">
                        — {track.subtitle}
                      </span>
                    </div>

                    <div className="current-status-tag">
                      {isFlowChanged(track.id as FlowTrackId) && <span className="badge text-bg-warning me-2">未保存</span>}
                      {currentVal === 'visible' && (
                        <span className="badge bg-success-subtle text-success-emphasis border border-success-subtle px-3 py-1">
                          ● 表示中
                        </span>
                      )}
                      {currentVal === 'grayed' && (
                        <span className="badge bg-secondary-subtle text-secondary border border-secondary px-3 py-1">
                          ▲ グレーアウト
                        </span>
                      )}
                      {currentVal === 'hidden' && (
                        <span className="badge bg-danger-subtle text-danger border border-danger px-3 py-1">
                          ✕ 非表示
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="card-body">
                    <p className="text-muted small mb-3">
                      <strong>含まれる業務フェーズ：</strong>
                      {track.phases.map((p, i) => (
                        <span key={p.step} className="me-2">
                          {i > 0 && ' → '}
                          {p.title}
                        </span>
                      ))}
                    </p>

                    <div className="row g-2">
                      {VISIBILITY_OPTIONS.map((opt) => {
                        const isSelected = currentVal === opt.value;
                        return (
                          <div key={opt.value} className="col-12 col-md-4">
                            <label
                              className={`feature-visibility-option-box ${
                                isSelected ? `selected selected-${opt.value}` : ''
                              }`}
                            >
                              <div className="d-flex align-items-center gap-2 mb-1">
                                <input
                                  type="radio"
                                  name={`flow-visibility-${track.id}`}
                                  value={opt.value}
                                  checked={isSelected}
                                  onChange={() =>
                                    handleVisibilityChange(track.id as FlowTrackId, opt.value)
                                  }
                                  className="form-check-input mt-0"
                                />
                                <span className="fw-bold opt-label">{opt.label}</span>
                              </div>
                              <p className="opt-desc mb-0 text-muted small">
                                {opt.description}
                              </p>
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="d-flex align-items-center justify-content-between flex-wrap gap-2 mt-4 pt-3 border-top">
            <button
              type="button"
              className="btn btn-outline-secondary"
              onClick={handleReset}
            >
              初期設定（すべて表示）に戻す
            </button>
            <div className="d-flex gap-2">
              <Link to="/" className="btn btn-outline-primary">
                トップへ戻る
              </Link>
              <button type="submit" className="btn btn-primary px-4 fw-bold" disabled={!flowsChanged}>
                設定を保存する
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* 保存が終わるまで閉じられず、ほかの操作もできない */}
      <Modal show={savingText !== null} backdrop="static" keyboard={false} animation={false} centered aria-label="保存中">
        <Modal.Body className="d-flex align-items-center gap-3" role="status">
          <span className="spinner-border text-primary flex-shrink-0" aria-hidden="true" />
          <span>{savingText}</span>
        </Modal.Body>
      </Modal>
    </div>
  );
};

export default FeatureSettings;

