import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  E2E_ITEM_CODE,
  E2E_SUPPLIER,
  E2E_WAREHOUSE,
  authenticate,
  createPurchaseOrder,
  deleteUnreceivedPurchaseOrders,
  getDisplaySettings,
  getItemDefaultLocation,
  getPurchaseOrder,
  isRegisterDefaultLocationConfirmEnabled,
  login,
  newApiContext,
  newRunId,
  requireEnv,
  saveDisplaySettings,
  setItemDefaultDestination,
  setItemDefaultLocation,
  type DisplaySetting,
  type PurchaseOrder,
  type Tokens,
} from './functional-helpers';

/**
 * 画面機能確認: 入庫処置画面(/inventory/purchase、PC向け)。
 * テストケースは docs/09_test_specifications/11_frontend_e2e_functional.md の FE-GR-* に対応する。
 *
 * 表示設定(ModelDisplaySetting)はシステム全体で共有される設定のため、開始時に退避して終了時に復元する。
 * 同じ理由で、このファイルのテストは1ワーカーで順番に実行する。
 */
test.describe.configure({ mode: 'default' });

const PATH = '/inventory/purchase';
const PREFIX = 'E2E-GR-';
// 一覧は入荷予定日の昇順で並ぶため、十分に古い日付にして1ページ目の先頭に来るようにする
const EXPECTED_ARRIVAL = '2000-01-01T00:00:00+09:00';
const ORDER_COUNT = 30; // 1ページ(25件)を超える件数
// デフォルト入庫棚番の登録確認(FE-GR-16〜18)専用の品番。他のテストの入庫で未登録確認が出ないよう、E2E_ITEM_CODE は登録済みにしておく
const DEFAULT_LOCATION_ITEM = 'E2E-GR-DEF-PC';

const DEFAULT_HEADERS = ['発注番号', '仕入先', '品番・品目', '品名', '入庫倉庫', '棚番', '発注数', '入庫済', '未入庫残', '入荷予定日', '状態', '入庫・操作'];

// 「ページ項目表示設定」画面(入庫処理)で保存した場合と同じく goods_receipt に保存する
const CUSTOM_SETTINGS: DisplaySetting[] = [
  { model_field_name: 'order_number', display_order: 1, is_search_field: true, search_order: 1 },
  { model_field_name: 'product_name', display_order: 2, display_name: '品名カスタム' },
  { model_field_name: 'quantity', display_order: 3 },
  { model_field_name: 'received_quantity', display_order: 4 },
  { model_field_name: 'status', display_order: 5 },
  { model_field_name: 'delivery_date', display_order: 6 },
  { model_field_name: 'delivered_quantity', display_order: 7 },
  { model_field_name: 'location', display_order: 8, is_list_display: false },
];
const CUSTOM_HEADERS = ['発注番号', '品名カスタム', '発注数量', '入庫済数量', 'ステータス', '納品日', '納品数', '入庫・操作'];

// 状態フィルタはタブ(ボタン)形式。searchOrder の status 引数(APIの値)から表示名を引く
const STATUS_TAB_LABELS: Record<string, string> = {
  pending: '未入庫',
  partially_received: '一部入庫',
  fully_received: '全量入庫済み',
};

let adminTokens: Tokens;
let generalTokens: Tokens;
let api: APIRequestContext;
let originalSettings: Record<string, DisplaySetting[]>;
let orders: PurchaseOrder[];

const headers = (page: Page) => page.locator('.goods-receipt-page table thead th');
const rows = (page: Page) => page.locator('.goods-receipt-page table tbody tr');
const modal = (page: Page) => page.locator('.modal-content');

async function setSettings(settings: DisplaySetting[]) {
  await saveDisplaySettings(api, 'purchase_order', []);
  await saveDisplaySettings(api, 'goods_receipt', settings);
}

// 入荷予定日(開始)の既定値は「今日」。テスト用の入庫予定は過去日付のため、開始日を空にして検索し直す
async function clearArrivalFrom(page: Page) {
  await page.locator('#search-expected_arrival_from').fill('');
  await page.getByRole('button', { name: '検索', exact: true }).click();
}

async function openPage(page: Page, tokens: Tokens = adminTokens) {
  await authenticate(page, tokens);
  await page.goto(PATH);
  await expect(page.getByRole('heading', { name: '入庫処置' })).toBeVisible();
  await clearArrivalFrom(page);
  // 状態の既定は「すべて表示」。過去の実行で入庫済みになった予定が混ざらないよう、未入庫に絞る
  await page.getByRole('button', { name: '未入庫', exact: true }).click();
  await expect(rows(page).first()).not.toHaveText('検索中...');
}

/** 発注番号で検索し、該当行を返す(発注番号が検索項目に設定されていること)。 */
async function searchOrder(page: Page, orderNumber: string, status = 'pending') {
  await page.getByRole('button', { name: STATUS_TAB_LABELS[status], exact: true }).click();
  await page.locator('#search-expected_arrival_from').fill('');
  await page.getByPlaceholder('発注番号を入力...').fill(orderNumber);
  await page.getByRole('button', { name: '検索', exact: true }).click();
  const row = rows(page).filter({ hasText: orderNumber });
  await expect(row).toHaveCount(1);
  return row;
}

test.beforeAll(async () => {
  const baseURL = test.info().project.use.baseURL!;
  adminTokens = await login(baseURL, requireEnv('E2E_USER_ID'), requireEnv('E2E_USER_PASSWORD'));
  generalTokens = await login(baseURL, requireEnv('E2E_GENERAL_USER_ID'), requireEnv('E2E_GENERAL_USER_PASSWORD'));
  api = await newApiContext(baseURL, adminTokens);

  originalSettings = {
    purchase_order: await getDisplaySettings(api, 'purchase_order'),
    goods_receipt: await getDisplaySettings(api, 'goods_receipt'),
  };

  await setItemDefaultLocation(api, E2E_ITEM_CODE, 'E2E-LOC');

  // 前回の実行が途中で終わった場合に残る未入庫のテストデータを片付けてから作成する
  await deleteUnreceivedPurchaseOrders(api, PREFIX);
  const runId = newRunId();
  orders = [];
  for (let i = 1; i <= ORDER_COUNT; i++) {
    const no = String(i).padStart(2, '0');
    orders.push(
      await createPurchaseOrder(api, {
        order_number: `${PREFIX}${runId}-${no}`,
        product_name: `E2E入庫テスト品 ${no}`,
        expected_arrival: EXPECTED_ARRIVAL,
      }),
    );
  }
});

test.afterAll(async () => {
  if (!api) return;
  if (originalSettings) {
    await saveDisplaySettings(api, 'purchase_order', originalSettings.purchase_order);
    await saveDisplaySettings(api, 'goods_receipt', originalSettings.goods_receipt);
  }
  await deleteUnreceivedPurchaseOrders(api, PREFIX);
  await api.dispose();
});

test('FE-GR-01 表示設定が未登録の場合、既定の列で見出しと明細の項目が表示されること', async ({ page }) => {
  await setSettings([]);
  await openPage(page);

  await expect(headers(page)).toHaveText(DEFAULT_HEADERS);
  await expect(rows(page)).toHaveCount(25);
  await expect(rows(page).first().locator('td')).toHaveText([
    orders[0].order_number,
    E2E_SUPPLIER,
    'E2E品目',
    'E2E入庫テスト品 01',
    E2E_WAREHOUSE,
    'E2E-LOC',
    '10',
    '0',
    '10',
    '2000/01/01',
    '未入庫',
    '入庫処理納品記録',
  ]);
  // 全ての明細行で、見出しと同じ数のセルが描画されていること
  for (const row of await rows(page).all()) {
    await expect(row.locator('td')).toHaveCount(DEFAULT_HEADERS.length);
  }
});

test('FE-GR-02 表示設定がある場合、設定した列・順序・カスタム表示名で表示されること', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);

  await expect(headers(page)).toHaveText(CUSTOM_HEADERS);
  await expect(rows(page).first().locator('td')).toHaveText([
    orders[0].order_number,
    'E2E入庫テスト品 01',
    '10',
    '0',
    '未入庫',
    '—',
    '—',
    '入庫処理納品記録',
  ]);
});

test('FE-GR-03 一覧表示対象の設定が無く検索項目のみ設定されている場合、既定の列で表示されること', async ({ page }) => {
  await setSettings([{ model_field_name: 'order_number', is_list_display: false, is_search_field: true }]);
  await openPage(page);

  await expect(page.getByPlaceholder('発注番号を入力...')).toBeVisible();
  await expect(headers(page)).toHaveText(DEFAULT_HEADERS);
  await expect(rows(page).first().locator('td')).toHaveCount(DEFAULT_HEADERS.length);
  await expect(rows(page).first().locator('td').first()).toHaveText(orders[0].order_number);
});

test('FE-GR-04 一般ユーザー(スタッフ権限なし)にも表示設定が反映されること', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  const settingsResponse = page.waitForResponse((r) => r.url().includes('/api/base/model-display-settings/'));
  const fieldsRequests: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/base/model-fields/')) fieldsRequests.push(r.url()); });
  await openPage(page, generalTokens);

  expect((await settingsResponse).status()).toBe(200);
  // 見出しは表示設定APIが返す名称で表示し、管理者専用の項目定義APIは呼ばない(403・監査ログを出さない)
  await expect(headers(page)).toHaveText(CUSTOM_HEADERS);
  expect(fieldsRequests).toEqual([]);
  await expect(rows(page).first().locator('td')).toHaveText([
    orders[0].order_number,
    'E2E入庫テスト品 01',
    '10',
    '0',
    '未入庫',
    '—',
    '—',
    '入庫処理納品記録',
  ]);
});

test('FE-GR-21 検索・ページ送りのたびに表示設定を取り直さず、一般ユーザーでも項目定義APIを呼ばないこと', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  const settingsRequests: string[] = [];
  const fieldsRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/base/model-display-settings/')) settingsRequests.push(r.url());
    if (r.url().includes('/api/base/model-fields/')) fieldsRequests.push(r.url());
  });
  await openPage(page, generalTokens);
  const afterOpen = settingsRequests.length;
  await searchOrder(page, orders[0].order_number);
  await searchOrder(page, orders[1].order_number);
  expect(settingsRequests.length).toBe(afterOpen);
  expect(fieldsRequests).toEqual([]);
});

test('FE-GR-14 仕入先・品番・入庫倉庫を列と検索項目に設定でき、スタッフ・一般ユーザーの両方で表示されること', async ({ page, browser }) => {
  await setSettings([
    { model_field_name: 'order_number', display_order: 1 },
    { model_field_name: 'supplier', display_order: 2 },
    { model_field_name: 'part_number', display_order: 3 },
    { model_field_name: 'warehouse', display_order: 4, is_search_field: true },
  ]);
  const expectedHeaders = ['発注番号', '仕入先', '品番', '入庫倉庫', '入庫・操作'];
  const expectedCells = [orders[0].order_number, E2E_SUPPLIER, E2E_ITEM_CODE, E2E_WAREHOUSE, '入庫処理納品記録'];

  await openPage(page);
  await expect(headers(page)).toHaveText(expectedHeaders);
  await expect(rows(page).first().locator('td')).toHaveText(expectedCells);

  await page.getByPlaceholder('入庫倉庫を入力...').fill(E2E_WAREHOUSE);
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(rows(page).first().locator('td').nth(3)).toHaveText(E2E_WAREHOUSE);
  await expect(page.locator('.pagination-controls span')).toHaveText(/（全 \d{2} 件）$/);
  for (const row of await rows(page).all()) {
    await expect(row.locator('td').nth(3)).toHaveText(E2E_WAREHOUSE);
  }

  const generalPage = await browser.newPage();
  await openPage(generalPage, generalTokens);
  await expect(headers(generalPage)).toHaveText(expectedHeaders);
  await expect(rows(generalPage).first().locator('td')).toHaveText(expectedCells);
  await generalPage.close();
});

test('FE-GR-15 ページ項目表示設定画面(入庫処理)で仕入先・品番・入庫倉庫を選択できること', async ({ page }) => {
  await setSettings([]);
  await authenticate(page, adminTokens);
  await page.goto('/system/page-display-settings');
  await expect(page.getByRole('heading', { name: 'ページ項目表示設定' })).toBeVisible();

  for (const label of ['仕入先 (入庫予定)', '品番 (入庫予定)', '入庫倉庫 (入庫予定)']) {
    await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
  }
});

test('FE-GR-05 検索項目で絞り込みができ、該当なしの場合はメッセージが表示されること', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);

  const row = await searchOrder(page, orders[4].order_number);
  await expect(rows(page)).toHaveCount(1);
  await expect(row.locator('td').nth(1)).toHaveText('E2E入庫テスト品 05');

  await page.getByPlaceholder('発注番号を入力...').fill('E2E-NOT-EXIST-ZZZ');
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(rows(page)).toHaveText(['該当する入庫予定データがありません上のステータスタブ（「すべて表示」など）や検索条件を切り替えてご確認ください。']);
});

test('FE-GR-06 ページ送りで次ページ・前ページの明細が表示されること', async ({ page }) => {
  await setSettings([]);
  await openPage(page);

  const info = page.locator('.pagination-controls span');
  const prev = page.getByRole('button', { name: '前へ' });
  const next = page.getByRole('button', { name: '次へ' });

  await expect(info).toHaveText(/^ページ 1 \/ \d+ （全 \d+ 件）$/);
  await expect(prev).toBeDisabled();
  await expect(rows(page)).toHaveCount(25);
  await expect(rows(page).first().locator('td').first()).toHaveText(orders[0].order_number);

  await next.click();
  await expect(info).toHaveText(/^ページ 2 \/ /);
  await expect(prev).toBeEnabled();
  await expect(rows(page).first().locator('td').first()).toHaveText(orders[25].order_number);
  await expect(rows(page).first().locator('td')).toHaveCount(DEFAULT_HEADERS.length);

  await prev.click();
  await expect(info).toHaveText(/^ページ 1 \/ /);
  await expect(rows(page).first().locator('td').first()).toHaveText(orders[0].order_number);
});

test('FE-GR-07 入庫モーダルに発注内容と初期値が表示されること', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);
  const order = orders[5];

  const row = await searchOrder(page, order.order_number);
  await row.getByRole('button', { name: '入庫処理', exact: true }).click();

  await expect(modal(page).locator('.mes-modal-title')).toHaveText('入庫処理の登録');
  const summary = modal(page).locator('.receipt-summary-item');
  await expect(summary.nth(0)).toContainText(order.order_number);
  await expect(summary.nth(1)).toContainText('E2E入庫テスト品 06');
  await expect(summary.nth(3)).toContainText('10 / 0');
  await expect(summary.nth(4)).toContainText('10');
  await expect(page.locator('#modal_received_quantity_input')).toHaveValue('10');
  await expect(page.locator('#modal_warehouse_input')).toHaveValue('E2E-WH');
  await expect(page.locator('#modal_location_input')).toHaveValue('E2E-LOC');

  await modal(page).getByRole('button', { name: 'キャンセル' }).click();
  await expect(modal(page)).toBeHidden();
});

test('FE-GR-08 入庫数量が0または残数量超過の場合、入庫処理が実行されないこと', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);
  const order = orders[6];
  let receiptRequests = 0;
  page.on('request', (r) => {
    if (r.url().includes('/process-receipt/')) receiptRequests++;
  });

  const row = await searchOrder(page, order.order_number);
  await row.getByRole('button', { name: '入庫処理', exact: true }).click();
  const quantity = page.locator('#modal_received_quantity_input');

  await quantity.fill('11');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();
  expect(await quantity.evaluate((el: HTMLInputElement) => el.validity.rangeOverflow)).toBe(true);

  await quantity.fill('0');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();
  expect(await quantity.evaluate((el: HTMLInputElement) => el.validity.rangeUnderflow)).toBe(true);

  await expect(modal(page)).toBeVisible();
  await expect(modal(page).locator('.alert-success')).toHaveCount(0);
  expect(receiptRequests).toBe(0);
  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(0);
});

test('FE-GR-09 全量入庫すると完了メッセージが表示され、全量入庫済みとして一覧に反映されること', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);
  const order = orders[7];

  const row = await searchOrder(page, order.order_number);
  await row.getByRole('button', { name: '入庫処理', exact: true }).click();
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();

  await expect(modal(page).locator('.alert-success')).toContainText(
    `発注番号「${order.order_number}」の入庫処理が完了し、在庫へ反映されました。`,
  );
  await expect(modal(page)).toBeHidden();
  // 未入庫の一覧からは消える
  await expect(rows(page)).toHaveText(['該当する入庫予定データがありません上のステータスタブ（「すべて表示」など）や検索条件を切り替えてご確認ください。']);

  const received = await searchOrder(page, order.order_number, 'fully_received');
  await expect(received.locator('td').nth(3)).toHaveText('10');
  await expect(received.locator('td').nth(4)).toHaveText('全量入庫済み');
  await expect(received.getByRole('button', { name: '入庫済', exact: true })).toBeDisabled();

  const saved = await getPurchaseOrder(api, order.id);
  expect(saved.received_quantity).toBe(10);
  expect(saved.status).toBe('fully_received');
});

test('FE-GR-10 一部入庫すると入庫済数量とステータス(一部入庫)が一覧に反映されること', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);
  const order = orders[8];

  const row = await searchOrder(page, order.order_number);
  await row.getByRole('button', { name: '入庫処理', exact: true }).click();
  await page.locator('#modal_received_quantity_input').fill('4');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();
  await expect(modal(page).locator('.alert-success')).toBeVisible();
  await expect(modal(page)).toBeHidden();

  const partial = await searchOrder(page, order.order_number, 'partially_received');
  await expect(partial.locator('td').nth(3)).toHaveText('4');
  await expect(partial.locator('td').nth(4)).toHaveText('一部入庫');

  const saved = await getPurchaseOrder(api, order.id);
  expect(saved.received_quantity).toBe(4);
  expect(saved.status).toBe('partially_received');
});

test('FE-GR-11 納品モーダルで納品日・納品数を保存でき、入庫済数量は変わらないこと', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);
  const order = orders[9];

  const row = await searchOrder(page, order.order_number);
  await row.getByRole('button', { name: '納品記録', exact: true }).click();
  await expect(modal(page).locator('.mes-modal-title')).toHaveText('納品記録の編集');
  await page.locator('#modal_delivery_date_input').fill('2026-09-30');
  await page.locator('#modal_delivered_quantity_input').fill('7');
  await modal(page).getByRole('button', { name: '納品記録を保存する' }).click();

  await expect(modal(page).locator('.alert-success')).toHaveText(
    `発注番号「${order.order_number}」の納品記録を保存しました。`,
  );
  await expect(modal(page)).toBeHidden();

  const updated = rows(page).filter({ hasText: order.order_number });
  await expect(updated.locator('td').nth(3)).toHaveText('0');
  await expect(updated.locator('td').nth(4)).toHaveText('未入庫');
  await expect(updated.locator('td').nth(5)).toHaveText('2026-09-30');
  await expect(updated.locator('td').nth(6)).toHaveText('7');

  const saved = await getPurchaseOrder(api, order.id);
  expect(saved.delivery_date).toBe('2026-09-30');
  expect(saved.delivered_quantity).toBe(7);
  expect(saved.received_quantity).toBe(0);
  expect(saved.status).toBe('pending');
});

test('FE-GR-12 入庫予定の取得に失敗した場合、エラーメッセージが表示されること', async ({ page }) => {
  await setSettings([]);
  await page.route('**/api/inventory/purchase-orders/?**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"e2e"}' }),
  );
  await openPage(page);

  await expect(rows(page)).toHaveText(['入庫予定データの取得中にエラーが発生しました。']);
  await expect(headers(page)).toHaveText(DEFAULT_HEADERS);
});

test('FE-GR-13 一部入庫の入庫予定は、残数量を追加で入庫できること', async ({ page }) => {
  await setSettings(CUSTOM_SETTINGS);
  const order = orders[10];
  const first = await api.post('/api/inventory/purchase-orders/process-receipt/', {
    data: { purchase_order_id: order.id, received_quantity: 4 },
  });
  expect(first.ok()).toBeTruthy();
  await openPage(page);

  const row = await searchOrder(page, order.order_number, 'partially_received');
  const receiveButton = row.getByRole('button', { name: '入庫処理', exact: true });
  await expect(receiveButton).toBeEnabled();
  await receiveButton.click();
  await expect(page.locator('#modal_received_quantity_input')).toHaveValue('6');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();
  await expect(modal(page).locator('.alert-success')).toBeVisible();

  const saved = await getPurchaseOrder(api, order.id);
  expect(saved.received_quantity).toBe(10);
  expect(saved.status).toBe('fully_received');
});

// ---- デフォルト入庫棚番の登録確認(FE-GR-16〜18) ----
const confirmDialog = (page: Page) => page.getByRole('dialog').filter({ hasText: 'デフォルト入庫棚番の登録' });

/** 品番のデフォルト入庫棚番を指定値にして、その品番の入庫予定を作成し、入庫モーダルを開く。 */
async function openReceiptModalFor(page: Page, defaultLocation: string) {
  test.skip(!(await isRegisterDefaultLocationConfirmEnabled(api)), '機能設定「デフォルト入庫棚番の登録確認」がOFFのため');
  await setItemDefaultLocation(api, DEFAULT_LOCATION_ITEM, defaultLocation);
  const order = await createPurchaseOrder(api, {
    order_number: `${PREFIX}${newRunId()}-D${Math.floor(Math.random() * 90 + 10)}`,
    product_name: 'E2Eデフォルト棚番確認品',
    expected_arrival: EXPECTED_ARRIVAL,
    part_number: DEFAULT_LOCATION_ITEM,
  });
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);
  const row = await searchOrder(page, order.order_number);
  await row.getByRole('button', { name: '入庫処理', exact: true }).click();
  await expect(modal(page).locator('.mes-modal-title')).toHaveText('入庫処理の登録');
  return order;
}

test('FE-GR-16 デフォルト入庫棚番が未登録の品番を入庫すると確認モーダルが表示され、「登録して入庫」で登録されること', async ({ page }) => {
  const order = await openReceiptModalFor(page, '');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();

  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`品番「${DEFAULT_LOCATION_ITEM}」のデフォルト入庫棚番が未登録です。`);
  await expect(dialog).toContainText('「E2E-LOC」をデフォルト入庫棚番として登録しますか？');
  // 確認が済むまで入庫は実行されない
  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(0);

  await dialog.getByRole('button', { name: '登録して入庫' }).click();
  await expect(dialog).toBeHidden();
  await expect(modal(page).locator('.alert-success')).toContainText('デフォルト入庫棚番に「E2E-LOC」を登録しました。');

  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(10);
  expect(await getItemDefaultLocation(api, DEFAULT_LOCATION_ITEM)).toBe('E2E-LOC');
});

test('FE-GR-17 確認モーダルで「登録しないで入庫」を選ぶと、入庫のみ実行されデフォルト入庫棚番は登録されないこと', async ({ page }) => {
  const order = await openReceiptModalFor(page, '');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();

  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '登録しないで入庫' }).click();
  await expect(dialog).toBeHidden();
  await expect(modal(page).locator('.alert-success')).toContainText('入庫処理が完了し、在庫へ反映されました。');
  await expect(modal(page).locator('.alert-success')).not.toContainText('デフォルト入庫棚番に');

  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(10);
  expect(await getItemDefaultLocation(api, DEFAULT_LOCATION_ITEM)).toBe('');
});

test('FE-GR-20 確認モーダルを×で閉じると、入庫は実行されず入庫処理の画面に戻ること', async ({ page }) => {
  const order = await openReceiptModalFor(page, '');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();

  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(modal(page).locator('.alert-success')).toHaveCount(0);

  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(0);
  expect(await getItemDefaultLocation(api, DEFAULT_LOCATION_ITEM)).toBe('');
  // 閉じた後も、改めて入庫を確定できる
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();
  await expect(dialog).toBeVisible();
});

test('FE-GR-18 デフォルト入庫棚番が登録済みの品番を入庫する場合、確認モーダルが表示されないこと', async ({ page }) => {
  const order = await openReceiptModalFor(page, 'E2E-REGISTERED');
  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();

  await expect(modal(page).locator('.alert-success')).toContainText('入庫処理が完了し、在庫へ反映されました。');
  await expect(confirmDialog(page)).toHaveCount(0);

  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(10);
  // 登録済みの棚番は上書きされない
  expect(await getItemDefaultLocation(api, DEFAULT_LOCATION_ITEM)).toBe('E2E-REGISTERED');
});

test('FE-GR-19 入庫予定に倉庫・棚番が無い場合、品番マスタのデフォルト入庫倉庫・棚番が初期値になり、そのまま入庫できること', async ({ page }) => {
  await setItemDefaultLocation(api, DEFAULT_LOCATION_ITEM, 'E2E-DEF-LOC');
  await setItemDefaultDestination(api, DEFAULT_LOCATION_ITEM, { default_warehouse: E2E_WAREHOUSE, default_location: 'E2E-DEF-LOC' });
  const order = await createPurchaseOrder(api, {
    order_number: `${PREFIX}${newRunId()}-M${Math.floor(Math.random() * 90 + 10)}`,
    product_name: 'E2Eデフォルト倉庫確認品',
    expected_arrival: EXPECTED_ARRIVAL,
    part_number: DEFAULT_LOCATION_ITEM,
    warehouse: null,
    location: null,
  });
  await setSettings(CUSTOM_SETTINGS);
  await openPage(page);
  const row = await searchOrder(page, order.order_number);
  await row.getByRole('button', { name: '入庫処理', exact: true }).click();

  await expect(page.locator('#modal_warehouse_input')).toHaveValue(E2E_WAREHOUSE);
  await expect(page.locator('#modal_location_input')).toHaveValue('E2E-DEF-LOC');

  await modal(page).getByRole('button', { name: '入庫を確定する' }).click();
  await expect(modal(page).locator('.alert-success')).toContainText('入庫処理が完了し、在庫へ反映されました。');
  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(10);
});
