import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button, Form, ListGroup, Spinner } from 'react-bootstrap';
import mobileMenuService from '../services/mobileMenuService';
import { MOBILE_MENU_ITEMS, type MobileMenuSetting } from '../config/mobileMenu';
import {
    GOODS_ISSUE_MOBILE_DATA_TYPE, GOODS_RECEIPT_MOBILE_DATA_TYPE, LOCATION_TRANSFER_MOBILE_DATA_TYPE,
} from '../config/mobileColumns';
import { PICKING_MOBILE_DATA_TYPE } from '../config/pickingColumns';
import { describeError } from '../utils/api';
import { t, registerTermTarget } from '../utils/terms';

const SCREEN_LINKS = [
    { type: GOODS_RECEIPT_MOBILE_DATA_TYPE, label: '入庫処理' },
    { type: PICKING_MOBILE_DATA_TYPE, label: '順立て・ピッキング' },
    { type: GOODS_ISSUE_MOBILE_DATA_TYPE, label: '完成品出庫' },
    { type: LOCATION_TRANSFER_MOBILE_DATA_TYPE, label: '棚番移動' },
];
registerTermTarget(SCREEN_LINKS);

const MobileDisplaySettings = () => {
    const [items, setItems] = useState<MobileMenuSetting[] | null>(null);
    const [saving, setSaving] = useState(false);
    const [status, setStatus] = useState<{ text: string; type: 'success' | 'danger' } | null>(null);

    useEffect(() => { mobileMenuService.get().then(setItems); }, []);

    const change = (next: MobileMenuSetting[]) => {
        setItems(next);
        setStatus(null);
    };

    const move = (index: number, offset: -1 | 1) => {
        if (!items) return;
        const next = [...items];
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        change(next);
    };

    const save = async () => {
        if (!items) return;
        setSaving(true);
        setStatus(null);
        try {
            setItems((await mobileMenuService.update(items)).items);
            setStatus({ text: '設定を保存しました。スマホでは画面を開き直すと反映されます。', type: 'success' });
        } catch (err) {
            setStatus({ text: describeError(err), type: 'danger' });
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="goods-receipt-page">
            <div className="system-subnav-bar">
                <Link to="/system/settings" className="system-subnav-link">← システム設定一覧</Link>
            </div>

            {status && <Alert variant={status.type}>{status.text}</Alert>}

            <div className="goods-receipt-table-card mb-3">
                <div className="px-3 py-2 border-bottom bg-light">
                    <strong className="text-dark">メニューの表示と順番</strong>
                    <div className="small text-secondary">
                        スマホのホームとメニューに出す機能を設定します。非表示にしてもメニューから消えるだけで、画面の利用は制限しません。
                    </div>
                </div>
                {!items ? (
                    <div className="text-center py-4"><Spinner animation="border" size="sm" /></div>
                ) : (
                    <ListGroup variant="flush">
                        {items.map((setting, index) => {
                            const label = t(MOBILE_MENU_ITEMS.find(i => i.key === setting.key)?.label ?? setting.key);
                            return (
                                <ListGroup.Item key={setting.key} className="d-flex align-items-center gap-3">
                                    <Button
                                        variant="outline-secondary" size="sm" aria-label={`${label}を上へ`}
                                        disabled={index === 0} onClick={() => move(index, -1)}
                                    >↑</Button>
                                    <Button
                                        variant="outline-secondary" size="sm" aria-label={`${label}を下へ`}
                                        disabled={index === items.length - 1} onClick={() => move(index, 1)}
                                    >↓</Button>
                                    <span className="fw-bold flex-grow-1">{label}</span>
                                    <Form.Check
                                        type="switch" id={`mobile-menu-${setting.key}`} label="表示" checked={setting.visible}
                                        onChange={e => change(items.map((s, i) => (i === index ? { ...s, visible: e.target.checked } : s)))}
                                    />
                                </ListGroup.Item>
                            );
                        })}
                    </ListGroup>
                )}
                <div className="px-3 py-2 border-top text-end">
                    <Button variant="primary" size="sm" className="fw-bold px-3" onClick={save} disabled={!items || saving}>
                        {saving ? '保存中...' : 'この設定で保存'}
                    </Button>
                </div>
            </div>

            <div className="goods-receipt-table-card mb-3">
                <div className="px-3 py-2 border-bottom bg-light">
                    <strong className="text-dark">各画面の表示項目</strong>
                    <div className="small text-secondary">画面を選ぶと、項目の表示・順番・表示名を設定できます。</div>
                </div>
                <ListGroup variant="flush">
                    {SCREEN_LINKS.map(screen => (
                        <ListGroup.Item key={screen.type} action as={Link} to={`/system/page-display-settings?type=${screen.type}`}>
                            {`${screen.label}の表示項目 ›`}
                        </ListGroup.Item>
                    ))}
                </ListGroup>
            </div>
        </div>
    );
};

export default MobileDisplaySettings;
