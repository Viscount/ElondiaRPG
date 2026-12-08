import type { PortraitFile, PortraitMeta } from './portraits'

export const BUILTIN_PORTRAIT_ID = 'builtin'
export const PORTRAIT_NAME_LIMIT = 64

export const PORTRAIT_PURPOSES = [
  { id: 'main', label: '主要形象' },
  { id: 'injured', label: '受傷' },
  { id: 'melee', label: '近戰攻擊' },
  { id: 'ranged', label: '遠程攻擊' },
  { id: 'casting', label: '法術施放' },
] as const

export type PortraitPurpose = (typeof PORTRAIT_PURPOSES)[number]['id']
export type SecondaryPortraitPurpose = Exclude<PortraitPurpose, 'main'>

export interface PortraitBindings {
  purposes: Partial<Record<SecondaryPortraitPurpose, string>>
  /** 技能 ID → 立繪 ID */
  skills: Record<string, string>
}

export interface PortraitLibrarySettings extends PortraitBindings {
  names?: Record<string, string>
}

export interface LibraryPortrait extends PortraitMeta {
  portraitId: string
}

export interface PortraitLibrary {
  mainId?: string
  images: LibraryPortrait[]
  bindings: PortraitBindings
  names?: PortraitLibrarySettings['names']
}

export interface PortraitLibraryFile extends PortraitLibrarySettings {
  /** null 表示這張圖與 portraits 裡同一角色的主要形象共用一份圖片。 */
  images: Record<string, PortraitFile | null>
}

export interface PortraitArchive {
  /** 主要形象與日誌插圖，保留舊版檔案格式。 */
  portraits?: Record<string, PortraitFile>
  portraitLibrary?: Record<string, PortraitLibraryFile>
}

export function portraitArchiveCount(archive: PortraitArchive): number {
  let count = Object.keys(archive.portraits ?? {}).length
  for (const library of Object.values(archive.portraitLibrary ?? {})) {
    count += Object.values(library?.images ?? {}).filter((image) => image && typeof image.data === 'string').length
  }
  return count
}
