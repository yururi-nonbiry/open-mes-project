/** カメラで読み取る対象 */
export type ScanMode = 'qr' | 'barcode' | 'both';

export const SCAN_MODE_LABELS: Record<ScanMode, string> = {
  qr: 'QR',
  barcode: 'バーコード',
  both: '両方',
};

// WASM(ZXing-C++)に指定するフォーマット名。linear_codes は1次元バーコード全般を指す。
// both は指定を絞らない(対応する全フォーマットを渡す)
const WASM_FORMATS: Record<Exclude<ScanMode, 'both'>, string[]> = {
  qr: ['qr_code', 'micro_qr_code', 'rm_qr_code'],
  barcode: ['linear_codes'],
};

export function wasmFormatsFor(mode: ScanMode, supported: string[]): string[] {
  if (mode === 'both') return supported;
  const formats = WASM_FORMATS[mode].filter(f => supported.includes(f));
  // 空の指定は BarcodeDetector が例外にするため、全対応にする
  return formats.length > 0 ? formats : supported;
}
