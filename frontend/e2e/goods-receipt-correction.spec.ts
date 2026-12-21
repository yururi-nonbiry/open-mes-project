import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  E2E_ITEM_CODE,
  E2E_WAREHOUSE,
  authenticate,
  createPurchaseOrder,
  deleteUnreceivedPurchaseOrders,
  getPurchaseOrder,
  login,
  newApiContext,
  newRunId,
  requireEnv,
  setItemDefaultLocation,
  type PurchaseOrder,
  type Tokens,
} from './functional-helpers';

/**
 * 画面機能確認: 入庫数の修正・取消、品番の複数デフォルト入庫場所(入庫フォームの即選択)。
 * PC(/inventory/purchase)は functional-hd、スマホ(/mobile/goods-receipt)は functional-smartphone で実行する。
 * 入庫実績のある入庫予定は削除できないため、テストの最後に取消して未入庫に戻し、削除する。
 */
test.describe.configure({ mode: 'default' });

const PREFIX = 'E2E-GC-';
const EXPECTED_ARRIVAL = '2000-03-01T00:00:00+09:00';
const MULTI_ITEM = 'E2E-GR-MULTI';

let tokens: Tokens;
let api: APIRequestContext;
let itemId: string | number;

async function setExtras(extras: { warehouse: string | null; location: string }[]) {
  const response = await api.patch(`/api/master/items/${itemId}/`, {
    data: { default_warehouse: E2E_WAREHOUSE, default_location: 'MULTI-A', extra_default_locations: extras },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function newOrder(suffix: string, extra: Record<string, unknown> = {}): Promise<PurchaseOrder> {
  return createPurchaseOrder(api, {
    order_number: `${PREFIX}${newRunId()}-${suffix}`,
    product_name: `E2E入庫修正品 ${suffix}`,
    expected_arrival: EXPECTED_ARRIVAL,
    ...extra,
  });
}

async function receive(order: PurchaseOrder, quantity: number) {
  const response = await api.post('/api/inventory/purchase-orders/process-receipt/', {
    data: { purchase_order_id: order.id, received_quantity: quantity, warehouse: E2E_WAREHOUSE, location: 'E2E-LOC' },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function cancelAllReceipts(orderId: string) {
  const list = await api.get(`/api/inventory/receipts/?purchase_order=${orderId}`);
  const { results } = (await list.json()) as { results: { id: string }[] };
  for (const r of results) await api.post(`/api/inventory/receipts/${r.id}/cancel/`);
}

const createdOrders: PurchaseOrder[] = [];

test.beforeAll(async () => {
  const baseURL = test.info().project.use.baseURL!;
  tokens = await login(baseURL, requireEnv('E2E_USER_ID'), requireEnv('E2E_USER_PASSWORD'));
  api = await newApiContext(baseURL, tokens);
  await setItemDefaultLocation(api, E2E_ITEM_CODE, 'E2E-LOC');
  await setItemDefaultLocation(api, MULTI_ITEM, 'MULTI-A');
  const items = await (await api.get('/api/master/items/')).json();
  itemId = (Array.isArray(items) ? items : items.data).find((i: { code: string }) => i.code === MULTI_ITEM).id;
  await setExtras([{ warehouse: null, location: 'MULTI-B' }]);
});

test.afterAll(async () => {
  if (!api) return;
  for (const o of createdOrders) await cancelAllReceipts(o.id);
  await deleteUnreceivedPurchaseOrders(api, PREFIX);
  await api.dispose();
});

// ---- PC ----
const modal = (page: Page) => page.locator('.modal-content');

async function openPc(page: Page, orderNumber: string) {
  await authenticate(page, tokens);
  await page.goto('/inventory/purchase');
  await expect(page.getByRole('heading', { name: '入庫処置' })).toBeVisible();
  await page.locator('#search-expected_arrival_from').fill('');
  await page.getByPlaceholder('発注番号を入力...').fill(orderNumber);
  await page.getByRole('button', { name: '検索', exact: true }).click();
  const row = page.locator('.goods-receipt-page table tbody tr').filter({ hasText: orderNumber });
  await expect(row).toHaveCount(1);
  return row;
}

test('FE-GC-01 PC: 入庫済みの数量を修正でき、入庫済数量・状態が連動すること', async ({ page }, info) => {
  test.skip(info.project.name !== 'functional-hd');
  const order = await newOrder('01');
  createdOrders.push(order);
  await receive(order, 6);

  const row = await openPc(page, order.order_number);
  await row.getByRole('button', { name: '入庫修正・取消' }).click();
  await expect(modal(page)).toContainText('入庫済 / 発注数量: 6 / 10');
  await modal(page).getByLabel('入庫数量').fill('4');
  await modal(page).getByRole('button', { name: '数量を修正' }).click();
  await expect(modal(page).locator('.alert-success')).toContainText('入庫数量を修正しました');
  await expect(modal(page)).toContainText('入庫済 / 発注数量: 4 / 10');

  const saved = await getPurchaseOrder(api, order.id);
  expect(saved.received_quantity).toBe(4);
  expect(saved.status).toBe('partially_received');

  // 発注数量を超える修正はエラーになり、数量は変わらない
  await modal(page).getByLabel('入庫数量').fill('11');
  await modal(page).getByRole('button', { name: '数量を修正' }).click();
  await expect(modal(page).locator('.alert-danger')).toBeVisible();
  expect((await getPurchaseOrder(api, order.id)).received_quantity).toBe(4);
});

test('FE-GC-02 PC: 入庫を取り消すと未入庫に戻り、修正ボタンが消えること', async ({ page }, info) => {
  test.skip(info.project.name !== 'functional-hd');
  const order = await newOrder('02');
  createdOrders.push(order);
  await receive(order, 10);

  const row = await openPc(page, order.order_number);
  await row.getByRole('button', { name: '入庫修正・取消' }).click();
  page.once('dialog', (d) => d.accept());
  await modal(page).getByRole('button', { name: '取消', exact: true }).click();
  await expect(modal(page).locator('.alert-success')).toContainText('入庫を取り消しました');
  // 取消後の再読み込みと重なるとクリックが取りこぼされることがあるため、閉じるまでやり直す
  await expect(async () => {
    await modal(page).getByRole('button', { name: '閉じる' }).click({ timeout: 1000 });
    await expect(modal(page)).toBeHidden({ timeout: 1500 });
  }).toPass({ timeout: 10000 });

  const saved = await getPurchaseOrder(api, order.id);
  expect(saved.received_quantity).toBe(0);
  expect(saved.status).toBe('pending');
  await expect(row.getByRole('button', { name: '入庫修正・取消' })).toHaveCount(0);
});

test('FE-GC-03 PC: 品番に複数の入庫場所があると、入庫モーダルでワンタップで入庫先を切り替えられること', async ({ page }, info) => {
  test.skip(info.project.name !== 'functional-hd');
  const order = await newOrder('03', { part_number: MULTI_ITEM, warehouse: null, location: null });
  createdOrders.push(order);

  const row = await openPc(page, order.order_number);
  await row.getByRole('button', { name: '入庫処理', exact: true }).click();
  await expect(page.locator('#modal_location_input')).toHaveValue('MULTI-A');
  await modal(page).getByRole('button', { name: 'MULTI-B' }).click();
  await expect(page.locator('#modal_location_input')).toHaveValue('MULTI-B');
  await modal(page).getByRole('button', { name: /MULTI-A/ }).click();
  await expect(page.locator('#modal_location_input')).toHaveValue('MULTI-A');
});

// ---- スマホ ----
const form = (page: Page) => page.locator('.mobile-receipt-modal-content');

async function openMobile(page: Page, orderNumber: string) {
  await authenticate(page, tokens);
  await page.goto('/mobile/goods-receipt');
  await expect(page.getByRole('heading', { name: '入庫処理' })).toBeVisible();
  await page.locator('#receipt-date-from').fill('');
  await page.getByPlaceholder('発注番号などで検索...').fill(orderNumber);
  const item = page.locator('.list-group-item').filter({ hasText: orderNumber });
  await expect(item).toHaveCount(1);
  await expect(page.locator('.list-group-item')).toHaveCount(1);
  return item;
}

test('FE-GC-04 スマホ: 入庫済みの予定が全件表示に出て、数量修正・取消ができること', async ({ page }, info) => {
  test.skip(info.project.name !== 'functional-smartphone');
  const order = await newOrder('04');
  createdOrders.push(order);
  await receive(order, 10);

  const item = await openMobile(page, order.order_number);
  await expect(item.getByText('入庫済み', { exact: true })).toBeVisible();
  await expect(item.getByRole('button', { name: '入庫処理' })).toBeDisabled();

  await item.getByRole('button', { name: '入庫数の修正・取消' }).click();
  await expect(form(page)).toContainText('入庫済 / 発注数量: 10 / 10');
  await form(page).getByLabel('入庫数量').fill('7');
  await form(page).getByRole('button', { name: '数量を修正' }).click();
  await expect(form(page).locator('.alert-success')).toContainText('入庫数量を修正しました');
  await expect(form(page)).toContainText('入庫済 / 発注数量: 7 / 10');
  expect((await getPurchaseOrder(api, order.id)).status).toBe('partially_received');

  page.once('dialog', (d) => d.accept());
  await form(page).getByRole('button', { name: '取消', exact: true }).click();
  await expect(form(page).locator('.alert-success')).toContainText('入庫を取り消しました');
  expect((await getPurchaseOrder(api, order.id)).status).toBe('pending');
});

test('FE-GC-05 スマホ: 品番に複数の入庫場所があると、入庫フォームで切り替えられること', async ({ page }, info) => {
  test.skip(info.project.name !== 'functional-smartphone');
  const order = await newOrder('05', { part_number: MULTI_ITEM, warehouse: null, location: null });
  createdOrders.push(order);

  const item = await openMobile(page, order.order_number);
  await item.getByRole('button', { name: '入庫処理' }).click();
  await expect(page.locator('#location')).toHaveValue('MULTI-A');
  await form(page).getByRole('button', { name: 'MULTI-B' }).click();
  await expect(page.locator('#location')).toHaveValue('MULTI-B');
});

test('FE-GC-06 スマホ: 「未入庫」に切り替えると入庫済みの予定が消え、選択が次回も保持されること', async ({ page }, info) => {
  test.skip(info.project.name !== 'functional-smartphone');
  const order = await newOrder('06');
  createdOrders.push(order);
  await receive(order, 10);

  await openMobile(page, order.order_number);
  await page.getByRole('button', { name: '未入庫', exact: true }).click();
  await expect(page.getByText('該当する入庫予定がありません。')).toBeVisible();
  await page.reload();
  await page.locator('#receipt-date-from').fill('');
  await page.getByPlaceholder('発注番号などで検索...').fill(order.order_number);
  await expect(page.getByText('該当する入庫予定がありません。')).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('mobileGoodsReceipt.listMode'));
});
