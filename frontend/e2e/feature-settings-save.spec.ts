import { test, expect, type Page } from '@playwright/test';

/**
 * 画面機能確認: 有効機能設定の未保存の表示と保存中のモーダル(/system/feature-settings)。
 * テストケースは docs/09_test_specifications/11_frontend_e2e_functional.md の FE-FSET-* に対応する。
 *
 * 画面の動きだけを確認するため API はすべて差し替える(テストユーザー・バックエンドは不要で、設定は変わらない)。
 */
const VISIBLE = { 'receipt-flow': 'visible', 'production-plan-flow': 'visible', 'production-issue-flow': 'visible' };

/** API を差し替えて画面を開く。PUT は release() を呼ぶまで応答しない。 */
async function open(page: Page) {
  let pending: ((status: number) => void) | null = null;
  await page.addInitScript(() => {
    localStorage.setItem('access_token', 'dummy');
    localStorage.setItem('refresh_token', 'dummy');
  });
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'PUT') {
      const status = await new Promise<number>((resolve) => { pending = resolve; });
      await route.fulfill({ status, json: status === 200 ? route.request().postDataJSON() : { error: '保存できません。' } });
      return;
    }
    const bodies: Record<string, unknown> = {
      '/api/users/session/': { isAuthenticated: true, isStaff: true, isSuperuser: true },
      '/api/base/workflow-visibility/': VISIBLE,
      '/api/base/schedule-date-defaults/': { schedule_date_from_offset_days: -7, schedule_date_to_offset_days: null },
      '/api/base/picking-search-fields/': { fields: ['product_code', 'plan_name'] },
      '/api/base/feature-options/': { confirm_register_default_location: false, merge_plans_on_allocation: false },
    };
    await route.fulfill({ json: bodies[path] ?? {} });
  });
  await page.goto('/system/feature-settings');
  return async (status = 200) => {
    await expect.poll(() => pending !== null).toBeTruthy();
    pending!(status);
    pending = null;
  };
}

const saving = (page: Page) => page.getByRole('dialog').filter({ hasText: '設定を保存しています' });

test('FE-FSET-01 業務フロー: 変更があるときだけ保存でき、保存中はモーダルを閉じられないこと', async ({ page }) => {
  const release = await open(page);
  const save = page.getByRole('button', { name: '設定を保存する' });
  const card = page.locator('.feature-flow-setting-card').first();
  await expect(save).toBeDisabled();

  await card.getByLabel('非表示').check();
  await expect(card).toHaveClass(/is-unsaved/);
  await expect(card.getByText('未保存')).toBeVisible();
  await expect(save).toBeEnabled();
  await card.getByRole('radio').first().check(); // 保存済みの値に戻すと変更なしになる
  await expect(card).not.toHaveClass(/is-unsaved/);
  await expect(save).toBeDisabled();

  await card.getByLabel('非表示').check();
  await save.click();
  await expect(saving(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.click(5, 5);
  await expect(saving(page)).toBeVisible();
  await release();
  await expect(saving(page)).toHaveCount(0);
  await expect(page.getByText('有効機能設定を保存しました。')).toBeVisible();
  await expect(card).not.toHaveClass(/is-unsaved/);
  await expect(save).toBeDisabled();
});

test('FE-FSET-02 業務フロー: 保存に失敗すると、未保存のままエラーを表示すること', async ({ page }) => {
  const release = await open(page);
  const save = page.getByRole('button', { name: '設定を保存する' });
  const card = page.locator('.feature-flow-setting-card').first();
  await card.getByLabel('非表示').check();
  await save.click();
  await release(400);
  await expect(saving(page)).toHaveCount(0);
  await expect(page.locator('.alert-danger').filter({ hasText: '保存できません。' })).toBeVisible();
  await expect(card).toHaveClass(/is-unsaved/);
  await expect(save).toBeEnabled();
});

test('FE-FSET-03 予定日・検索対象・用語: 変更があるときだけ保存でき、保存後は無効に戻ること', async ({ page }) => {
  const release = await open(page);
  const dates = page.getByRole('button', { name: '初期値を保存' });
  const fields = page.getByRole('button', { name: '検索対象を保存' });
  const terms = page.getByRole('button', { name: '呼び方を保存' });
  await expect(page.locator('#schedule-date-from-offset')).toHaveValue('-7');
  await expect(dates).toBeDisabled();
  await expect(fields).toBeDisabled();
  await expect(terms).toBeDisabled();

  await page.locator('#schedule-date-to-offset').fill('14');
  await expect(page.locator('#schedule-date-to-offset')).toHaveClass(/setting-unsaved/);
  await dates.click();
  await expect(saving(page)).toBeVisible();
  await release();
  await expect(saving(page)).toHaveCount(0);
  await expect(dates).toBeDisabled();

  // 外して付け直すと選んだ順は変わるが、内容は同じなので変更なし
  const code = page.locator('#picking-search-product_code');
  await code.uncheck();
  await expect(fields).toBeEnabled();
  await code.check();
  await expect(fields).toBeDisabled();
  await code.uncheck();
  await fields.click();
  await release();
  await expect(saving(page)).toHaveCount(0);
  await expect(fields).toBeDisabled();

  await page.locator('#term-part').fill('材料');
  let dialogText = '';
  page.once('dialog', async (dialog) => {
    dialogText = dialog.message();
    await dialog.accept();
  });
  await terms.click();
  await release();
  await expect.poll(() => dialogText).toContain('用語の呼び方を保存しました');
  await expect(saving(page)).toHaveCount(0);
  await expect(terms).toBeDisabled();
});

test('FE-FSET-04 即時保存の設定: 保存中はモーダルを表示すること', async ({ page }) => {
  const release = await open(page);
  await page.locator('#merge-plans-on-allocation').click();
  await expect(saving(page)).toBeVisible();
  await release(400);
  await expect(saving(page)).toHaveCount(0);
  await expect(page.locator('#merge-plans-on-allocation')).not.toBeChecked();
});
