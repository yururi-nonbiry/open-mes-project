/** モデルの一覧ではない画面の項目定義と、ページ項目表示設定の適用 */
export interface ScreenColumn {
    name: string;
    label: string;
    help: string;
    align?: 'end';
    /** 設定で表示ONにするまで出さない項目 */
    defaultHidden?: boolean;
    /** カードの見出しにするとき、項目名を付けず値だけを出す */
    plainHeading?: boolean;
}

/** カードの見出しの文言。表示名を変えた場合と、値だけでは何か分からない項目には項目名を付ける */
export const headingText = (column: ScreenColumn & { title: string }, value: string): string =>
    column.plainHeading && column.title === column.label ? value : `${column.title}: ${value}`;

interface DisplaySettingLike {
    model_field_name: string;
    display_name?: string | null;
    display_order: number;
    is_list_display: boolean;
}

/** 設定(表示/非表示・並び順・表示名)を列定義に適用する。設定が無い列は既定の位置に表示する */
export function applyColumnSettings(columns: ScreenColumn[], settings: DisplaySettingLike[]): (ScreenColumn & { title: string })[] {
    const byName = new Map(settings.map(s => [s.model_field_name, s]));
    return columns
        .map((c, index) => ({ c, setting: byName.get(c.name), index }))
        .filter(({ c, setting }) => (setting ? setting.is_list_display : !c.defaultHidden))
        .sort((a, b) => (a.setting?.display_order ?? (a.index + 1) * 10) - (b.setting?.display_order ?? (b.index + 1) * 10))
        .map(({ c, setting }) => ({ ...c, title: setting?.display_name || c.label }));
}
