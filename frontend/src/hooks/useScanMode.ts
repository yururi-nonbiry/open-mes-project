import { useState } from 'react';
import { SCAN_MODE_LABELS, type ScanMode } from '../utils/scanMode';

const STORAGE_KEY = 'scanMode';

/** 読み取り対象の選択。端末ごとに記憶し、次にカメラを開いたときも使う。 */
export function useScanMode(): [ScanMode, (mode: ScanMode) => void] {
  const [mode, setMode] = useState<ScanMode>(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved && Object.keys(SCAN_MODE_LABELS).includes(saved) ? (saved as ScanMode) : 'both';
  });
  const changeMode = (next: ScanMode) => {
    localStorage.setItem(STORAGE_KEY, next);
    setMode(next);
  };
  return [mode, changeMode];
}
