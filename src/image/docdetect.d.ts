declare const DMDoc: {
  detect(gray: Uint8Array, w: number, h: number, opt?: unknown): { quad: [number, number][]; area: number; touch: boolean; contrast: number } | null;
  detectLines(gray: Uint8Array, w: number, h: number, opt?: unknown): { quad: [number, number][]; area: number } | null;
};
export default DMDoc;
