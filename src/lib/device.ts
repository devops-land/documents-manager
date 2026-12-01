/* Phone or desktop? Phones get smaller memory budgets and never PaddleOCR-VL or the 7B model. */
export function isPhone(): boolean {
  try {
    const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
    if (nav.userAgentData?.mobile === true) return true;
    const ua = nav.userAgent || "";
    if (/iPhone|iPod|iPad|Android|Mobi/i.test(ua)) return true;
    if (/Macintosh/i.test(ua) && (nav.maxTouchPoints || 0) > 1) return true; // iPadOS reports as a Mac
    if (matchMedia("(pointer: coarse) and (max-width: 900px)").matches) return true;
  } catch { /* ignore */ }
  return false;
}

export type DeviceClass = "phone" | "laptop";
export const deviceClass = (): DeviceClass => (isPhone() ? "phone" : "laptop");

export interface GpuInfo {
  webgpu: boolean;
  f16: boolean;
  why?: string;
}

let gpuProbe: Promise<GpuInfo> | null = null;
export function probeGpu(): Promise<GpuInfo> {
  if (gpuProbe) return gpuProbe;
  gpuProbe = (async () => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o?: unknown): Promise<{ features: Set<string> } | null> } }).gpu;
    if (!gpu) return { webgpu: false, f16: false, why: "WebGPU is not available here" };
    try {
      const a = await gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!a) return { webgpu: false, f16: false, why: "no WebGPU adapter" };
      return { webgpu: true, f16: a.features.has("shader-f16") };
    } catch (e) {
      return { webgpu: false, f16: false, why: String(e) };
    }
  })();
  return gpuProbe;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function fmtBytes(n: number): string {
  if (!n) return "0 MB";
  if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + " GB";
  if (n >= 1e7) return Math.round(n / 1e6) + " MB";
  return (n / 1e6).toFixed(1).replace(/\.0$/, "") + " MB";
}
