import { useEffect, useRef, type RefObject } from 'react';
import { BarcodeFormat, BrowserMultiFormatReader, DecodeHintType, NotFoundException } from '@zxing/library';
import { wasmFormatsFor, type ScanMode } from '../utils/scanMode';

// WASM 版の BarcodeDetector 互換 API(barcode-detector)を扱うための最小限の型
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement | HTMLCanvasElement): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<string[]>;
}

const SCAN_INTERVAL_MS = 120;
// detect() が例外を返し続ける場合に ZXing へ切り替えるまでの連続失敗回数(約4秒分)
const MAX_CONSECUTIVE_DETECT_ERRORS = 30;
// detect() がこの時間内に返らない場合は固まったとみなし ZXing(JS) に切り替える。
// WASM は初回にモジュールを読み込むため長めにしてある
const WASM_DETECT_TIMEOUT_MS = 10000;
// canvas 経由で検出するときの長辺の上限(処理負荷を抑える)
const MAX_CANVAS_LONG_SIDE = 1920;
// 画面上の枠(ファインダー)より少し広めに切り抜くための倍率。表示と映像のずれを吸収する
const FINDER_CROP_MARGIN = 1.3;

/**
 * 解析する映像の範囲(映像ピクセル座標)を返す。
 * 画面上のファインダー枠を、object-fit: cover の表示から映像座標に変換して切り抜く。
 * 枠が見つからない・計算できない場合は映像全体を返す。
 */
const scanRegion = (video: HTMLVideoElement) => {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const full = { sx: 0, sy: 0, sw: vw, sh: vh };
  const finder = video.parentElement?.querySelector('.qrscan__finder');
  const vr = video.getBoundingClientRect();
  if (!finder || !vw || !vh || !vr.width || !vr.height) return full;
  const fr = finder.getBoundingClientRect();
  if (!fr.width || !fr.height) return full;

  const scale = Math.max(vr.width / vw, vr.height / vh);
  const offX = (vw * scale - vr.width) / 2;
  const offY = (vh * scale - vr.height) / 2;
  const cx = (fr.left + fr.width / 2 - vr.left + offX) / scale;
  const cy = (fr.top + fr.height / 2 - vr.top + offY) / scale;
  const hw = (fr.width * FINDER_CROP_MARGIN) / scale / 2;
  const hh = (fr.height * FINDER_CROP_MARGIN) / scale / 2;
  const x0 = Math.max(0, Math.floor(cx - hw));
  const y0 = Math.max(0, Math.floor(cy - hh));
  const x1 = Math.min(vw, Math.ceil(cx + hw));
  const y1 = Math.min(vh, Math.ceil(cy + hh));
  if (x1 - x0 < 16 || y1 - y0 < 16) return full;
  return { sx: x0, sy: y0, sw: x1 - x0, sh: y1 - y0 };
};
class DetectTimeoutError extends Error {}
const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new DetectTimeoutError('detect timeout')), ms);
    p.then(
      v => { clearTimeout(t); resolve(v); },
      e => { clearTimeout(t); reject(e); },
    );
  });
// ZXing のスキャン間隔(既定 500ms)。短くして取りこぼしを減らす
const ZXING_SCAN_INTERVAL_MS = 100;

// 高密度QR(日本語混じりの長文など)を読み取れるよう高解像度を要求する
const VIDEO_CONSTRAINTS: MediaStreamConstraints = {
  video: {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
  },
  audio: false,
};

// ZXing(JS)に指定するフォーマット。both は指定せず自動判定に任せる
const ZXING_FORMATS: Record<Exclude<ScanMode, 'both'>, BarcodeFormat[]> = {
  qr: [BarcodeFormat.QR_CODE],
  barcode: [
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.CODE_93,
    BarcodeFormat.CODABAR,
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.ITF,
    BarcodeFormat.RSS_14,
    BarcodeFormat.RSS_EXPANDED,
  ],
};

// 文字コード(UTF-8 / Shift_JIS)は CHARACTER_SET を固定せず ZXing の自動判定に任せる。
// TRY_HARDER は1フレームの処理が非常に重く、画面が固まる・読み取れなくなる原因になるため使わない。
const zxingHints = (mode: ScanMode) => {
  const hints = new Map<DecodeHintType, unknown>();
  if (mode !== 'both') hints.set(DecodeHintType.POSSIBLE_FORMATS, ZXING_FORMATS[mode]);
  return hints;
};

interface UseQrScannerOptions {
  /** 読み取る対象。カメラ起動中の変更も反映する */
  mode: ScanMode;
  /** true の間カメラを起動してスキャンする */
  isOpen: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  /** 読み取り成功時。呼び出し側でカメラを閉じること */
  onResult: (text: string) => void;
  /** カメラ起動失敗・読み取り異常時。呼び出し側でカメラを閉じること */
  onError: (err: unknown) => void;
}

/**
 * カメラでQR/バーコードを読み取るフック。
 * WASM(ZXing-C++)で読み取り、使えない場合のみ ZXing(JS) にフォールバックする。
 */
export function useQrScanner({ mode, isOpen, videoRef, onResult, onError }: UseQrScannerOptions): void {
  // コールバックは ref 経由で最新を参照し、effect の再実行を避ける
  const onResultRef = useRef(onResult);
  const onErrorRef = useRef(onError);
  onResultRef.current = onResult;
  onErrorRef.current = onError;
  // 対象の切り替えでカメラを再起動しないよう、ref 経由で参照する
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const zxingReaderRef = useRef<BrowserMultiFormatReader | null>(null);

  useEffect(() => {
    if (zxingReaderRef.current) zxingReaderRef.current.hints = zxingHints(mode);
  }, [mode]);

  useEffect(() => {
    const video = videoRef.current;
    if (!isOpen || !video) return;

    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let zxingReader: BrowserMultiFormatReader | null = null;

    // カメラを確実に停止する。React の再描画(video 要素の破棄)に頼らず、結果確定時にも即座に呼ぶ
    const stopCamera = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        zxingReader?.reset();
      } catch {
        /* 無視 */
      }
      stream?.getTracks().forEach(t => t.stop());
      stream = null;
      const attached = video.srcObject;
      if (attached instanceof MediaStream) attached.getTracks().forEach(t => t.stop());
      video.srcObject = null;
    };

    const finish = (text: string) => {
      if (cancelled) return;
      cancelled = true;
      stopCamera();
      onResultRef.current(text);
    };
    const fail = (err: unknown) => {
      if (cancelled) return;
      cancelled = true;
      stopCamera();
      onErrorRef.current(err);
    };

    const startZxing = async () => {
      zxingReader = new BrowserMultiFormatReader(zxingHints(modeRef.current), ZXING_SCAN_INTERVAL_MS);
      zxingReaderRef.current = zxingReader;
      await zxingReader.decodeFromConstraints(VIDEO_CONSTRAINTS, video, (result, error) => {
        if (cancelled) return;
        if (result) {
          finish(result.getText());
        } else if (error && !(error instanceof NotFoundException)) {
          fail(error);
        }
      });
      // 起動待ちの間に閉じられた場合、後から開始されたカメラが残らないよう止め直す
      if (cancelled) stopCamera();
    };

    // BarcodeDetector 互換の WASM(ZXing-C++)検出器でスキャンする。
    // 使えなくなった場合は onUnusable で次の方式へ切り替える。
    const startDetector = async (
      Detector: BarcodeDetectorConstructor,
      onUnusable: () => void,
    ) => {
      const label = 'WASM(ZXing-C++)';
      const supported = await Detector.getSupportedFormats();
      let detectorMode = modeRef.current;
      let detector = new Detector({ formats: wasmFormatsFor(detectorMode, supported) });

      stream = await navigator.mediaDevices.getUserMedia(VIDEO_CONSTRAINTS);
      if (cancelled) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      // 連続オートフォーカスを試みる(非対応端末では無視)
      try {
        const track = stream.getVideoTracks()[0];
        await track.applyConstraints({
          advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
        });
      } catch {
        /* 非対応は無視 */
      }
      video.srcObject = stream;
      await video.play();
      if (cancelled) {
        stopCamera();
        return;
      }

      // video 要素を直接 detect() に渡すと InvalidStateError になる端末があるため、
      // canvas に描画(縮小して処理負荷を抑える)してから渡す。
      let consecutiveErrors = 0;
      let canvas: HTMLCanvasElement | null = null;
      const detectFrame = () => {
        if (!canvas) canvas = document.createElement('canvas');
        const { sx, sy, sw, sh } = scanRegion(video);
        const scale = Math.min(1, MAX_CANVAS_LONG_SIDE / Math.max(sw, sh));
        const w = Math.round(sw * scale);
        const h = Math.round(sh * scale);
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        canvas.getContext('2d', { willReadFrequently: true })?.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
        return detector.detect(canvas);
      };

      const tick = async () => {
        if (cancelled) return;
        try {
          if (video.readyState >= 2) {
            if (detectorMode !== modeRef.current) {
              detectorMode = modeRef.current;
              detector = new Detector({ formats: wasmFormatsFor(detectorMode, supported) });
            }
            const codes = await withTimeout(detectFrame(), WASM_DETECT_TIMEOUT_MS);
            consecutiveErrors = 0;
            // 検出中に対象が切り替えられた場合、切り替え前の対象の結果は採用しない
            const hit = detectorMode === modeRef.current ? codes.find(c => c.rawValue) : undefined;
            if (hit) {
              finish(hit.rawValue);
              return;
            }
          }
        } catch (e) {
          if (cancelled) return;
          const giveUp = () => {
            console.warn(`${label} が使えないため別の方式に切り替えます`, e);
            stopCamera();
            onUnusable();
          };
          if (e instanceof DetectTimeoutError) {
            giveUp();
            return;
          }
          consecutiveErrors++;
          if (consecutiveErrors >= MAX_CONSECUTIVE_DETECT_ERRORS) {
            giveUp();
            return;
          }
        }
        timer = setTimeout(tick, SCAN_INTERVAL_MS);
      };
      tick();
    };

    const startWasm = async () => {
      try {
        const { WasmBarcodeDetector } = await import('../utils/zxingWasmDetector');
        if (cancelled) return;
        await startDetector(
          WasmBarcodeDetector as unknown as BarcodeDetectorConstructor,
          () => {
            startZxing().catch(fail);
          },
        );
      } catch (err) {
        if (cancelled) return;
        if (isCameraError(err)) throw err;
        console.warn('WASM での起動に失敗したため ZXing(JS) にフォールバックします', err);
        stopCamera();
        await startZxing();
      }
    };

    const isCameraError = (err: unknown) =>
      err instanceof DOMException &&
      ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SecurityError'].includes(err.name);

    const start = async () => {
      // 端末標準の BarcodeDetector は Android Chrome で使えなくなることがあるため使わず、
      // WASM(ZXing-C++)を使う。失敗した場合のみ ZXing(JS) にフォールバックする。
      await startWasm();
    };

    start().catch(fail);

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [isOpen, videoRef]);

}
