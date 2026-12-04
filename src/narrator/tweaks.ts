// 微調（以目前的圖為底重畫）的預設：形象圖與日誌插圖共用（docs/PORTRAITS.md 第 6、7.1 節）。
// 獨立一個檔案、不引用 store：stores/scenes.ts 在載入時就要用，放在 portraits.ts 會因為循環引用拿到 undefined

/** 一般模式的微調：選一個（或自己寫一句），以目前的圖為底重畫 */
export interface TweakPreset {
  label: string
  /** 重繪強度 */
  strength: number
  /** 加在提示詞後面的英文（標籤或短語） */
  add: string
  /** 另外加進負面提示詞 */
  negative?: string
}

export const TWEAKS: Record<string, TweakPreset> = {
  variation: { label: '小幅變化', strength: 0.35, add: '' },
  smile: { label: '微笑', strength: 0.5, add: 'smile, happy' },
  shy: { label: '害羞', strength: 0.5, add: 'blush, shy, embarrassed' },
  angry: { label: '生氣', strength: 0.5, add: 'angry, frown' },
  sad: { label: '難過', strength: 0.5, add: 'sad, teary eyes' },
  fix: { label: '修正崩壞', strength: 0.3, add: 'detailed face, detailed hands', negative: 'bad hands, bad anatomy, deformed, extra fingers' },
}
/** 自己寫想改什麼時的重繪強度 */
export const TWEAK_TEXT_STRENGTH = 0.55

/** OpenAI 的改圖是照文字指示改：把微調寫成指示 */
export function editInstruction(change: string): string {
  return [
    change ? `Edit this image: ${change}.` : 'Redraw this image with small natural variations.',
    'Keep the same character, face, hairstyle, outfit, art style and composition.',
  ].join(' ')
}
