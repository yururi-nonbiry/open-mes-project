import { defineConfig, devices } from '@playwright/test';

/**
 * レスポンシブ表示確認(スマホ/HD/FullHD)で使用するビューポート定義。
 * ドキュメント側(docs/09_test_specifications/)ではモード名のみを参照し、
 * 実際のpx値はここを単一の情報源として管理する。
 *
 * スマホモードは devices['iPhone 13'] のビューポート/User-Agentを使用する。
 * User-Agentがモバイル向けの値になることで、frontend/src/App.tsx の MobileRedirector が
 * 行うUser-Agent判定(/mobile配下への振り分け)を実機に近い形で再現できる。
 * レンダリングエンジンはWebKitの追加インストールを避けるためChromiumに固定している。
 */
const smartphoneViewport = { ...devices['iPhone 13'], browserName: 'chromium' as const };
const hdViewport = { viewport: { width: 1280, height: 720 } };
const fullhdViewport = { viewport: { width: 1920, height: 1080 } };

const AUTH_STATE_FILE = 'e2e/.auth/user.json';

// 画面機能確認(docs/09_test_specifications/11_frontend_e2e_functional.md)。テストデータの登録や
// 表示設定の変更を伴うため、レスポンシブ表示確認とは別スイートとして E2E_SUITE=functional の時だけ実行する
// (npm run test:e2e:functional が設定する)。日時の表示を検証するためタイムゾーンを固定している。
const functionalUse = { locale: 'ja-JP', timezoneId: 'Asia/Tokyo' };
const functionalProjects = [
  {
    name: 'functional-hd',
    testMatch: ['**/goods-receipt.spec.ts', '**/goods-receipt-correction.spec.ts', '**/qr-code-action-settings.spec.ts', '**/data-import-plan.spec.ts', '**/shipment-schedule.spec.ts', '**/inventory-move-modal.spec.ts', '**/inspection-history.spec.ts', '**/session-and-workflow.spec.ts', '**/quality-master-modal.spec.ts', '**/goods-issue.spec.ts', '**/inventory-lists.spec.ts', '**/terminology.spec.ts', '**/manual-search.spec.ts', '**/production-plan-merge.spec.ts', '**/picking-search-fields.spec.ts', '**/allocation-purpose-column.spec.ts', '**/picking-columns.spec.ts', '**/work-progress-completion.spec.ts', '**/feature-settings-save.spec.ts'],
    use: { ...hdViewport, ...functionalUse },
  },
  {
    name: 'functional-smartphone',
    testMatch: ['**/goods-receipt-mobile.spec.ts', '**/goods-receipt-correction.spec.ts', '**/picking-search-fields.spec.ts', '**/picking-columns.spec.ts', '**/mobile-password-expired.spec.ts', '**/mobile-picking-pages.spec.ts', '**/mobile-location-transfer.spec.ts'],
    use: { ...smartphoneViewport, ...functionalUse },
  },
];

const isFunctionalSuite = process.env.E2E_SUITE === 'functional';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // 画面機能確認はシステム全体で共有する設定(用語・検索対象など)を一時的に変更するため、プロジェクト間も含めて直列に実行する
  workers: process.env.E2E_SUITE === 'functional' ? 1 : undefined,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  projects: isFunctionalSuite ? functionalProjects : [
    // ログイン画面(未認証)の検証。
    { name: 'login-smartphone', testMatch: '**/login.spec.ts', use: smartphoneViewport },
    { name: 'login-hd', testMatch: '**/login.spec.ts', use: hdViewport },
    { name: 'login-fullhd', testMatch: '**/login.spec.ts', use: fullhdViewport },

    // ログイン後の画面検証で使い回す認証状態(storageState)を作成する。
    { name: 'auth-setup', testMatch: '**/auth.setup.ts', use: hdViewport },

    // ログイン後の画面の検証。デスクトップ画面はhd/fullhdのみ、モバイル専用画面はsmartphoneのみが対象
    // (frontend/e2e/desktop-pages.spec.ts, frontend/e2e/mobile-pages.spec.ts のコメントを参照)。
    {
      name: 'smartphone',
      testMatch: '**/mobile-pages.spec.ts',
      dependencies: ['auth-setup'],
      use: { ...smartphoneViewport, storageState: AUTH_STATE_FILE },
    },
    {
      name: 'hd',
      testMatch: '**/desktop-pages.spec.ts',
      dependencies: ['auth-setup'],
      use: { ...hdViewport, storageState: AUTH_STATE_FILE },
    },
    {
      name: 'fullhd',
      testMatch: '**/desktop-pages.spec.ts',
      dependencies: ['auth-setup'],
      use: { ...fullhdViewport, storageState: AUTH_STATE_FILE },
    },
  ],
});
