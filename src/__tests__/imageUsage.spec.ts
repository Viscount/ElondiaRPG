// 圖像設定的用途分配：形象插圖、日誌插圖、成人場景各用哪個服務（docs/PORTRAITS.md 第 1 節）
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import ImageSettings from '@/components/ImageSettings.vue'
import { useImageSettings } from '@/stores/image'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

describe('ComfyUI model settings', () => {
  it.each(['unet', 'moss'] as const)('selects a %s model and sampler from the full server lists', async (mode) => {
    const pinia = createPinia()
    const image = useImageSettings(pinia)
    image.service = 'comfyui'
    image.addPreset(mode)
    image.preset().unet = 'first.safetensors'
    image.preset().sampler = 'euler'
    const models = ['first.safetensors', 'folder/second.safetensors']
    const samplers = ['euler', 'dpmpp_2m', 'heun']
    const defs: Record<string, Record<string, unknown[]>> = {
      UNETLoader: { unet_name: ['COMBO', { options: models }] },
      KSampler: { sampler_name: [samplers] },
    }
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const node = String(input).split('/').at(-1)!
      return Response.json(defs[node] ? { [node]: { input: { required: defs[node] } } } : {})
    })
    const view = mount(ImageSettings, { global: { plugins: [pinia] } })
    try {
      const model = view.get<HTMLSelectElement>('select[name="unet"]')
      expect(model.element.disabled).toBe(true)
      expect(model.element.value).toBe('first.safetensors')
      expect(view.findAll('label').filter((label) => label.text().includes('UNet') && label.find('input:not([type])').exists())).toHaveLength(0)

      await flushPromises()
      expect(model.element.disabled).toBe(false)
      expect(Array.from(model.element.options, (o) => o.value)).toEqual(models)
      await model.setValue('folder/second.safetensors')
      expect(image.preset().unet).toBe('folder/second.safetensors')

      await view.findAll('[role="tab"]').find((tab) => tab.text() === '尺寸與取樣')!.trigger('click')
      const sampler = view.get<HTMLSelectElement>('select[name="sampler"]')
      expect(sampler.element.value).toBe('euler')
      expect(Array.from(sampler.element.options, (o) => o.value)).toEqual(samplers)
      await sampler.setValue('dpmpp_2m')
      expect(image.preset().sampler).toBe('dpmpp_2m')

      models.pop()
      samplers.length = 0
      await view.findAll('button').find((button) => button.text() === '連線並讀取清單')!.trigger('click')
      await flushPromises()
      expect(model.element.value).toBe('folder/second.safetensors')
      expect(model.element.selectedOptions[0]?.disabled).toBe(true)
      expect(sampler.element.disabled).toBe(true)
      expect(sampler.element.value).toBe('dpmpp_2m')
    } finally {
      view.unmount()
      fetch.mockRestore()
    }
  })
})

describe('image services by use', () => {
  it('falls back from adult scenes to scenes to portraits', () => {
    const image = useImageSettings()
    image.service = 'openai'
    expect([image.sceneService(false), image.sceneService(true)]).toEqual(['openai', 'openai'])
    image.sceneGeneralService = 'comfyui'
    expect([image.sceneService(false), image.sceneService(true)]).toEqual(['comfyui', 'comfyui'])
    image.sceneAdultService = 'novelai'
    expect([image.sceneService(false), image.sceneService(true)]).toEqual(['comfyui', 'novelai'])
    expect(image.usedServices()).toEqual(['openai', 'comfyui', 'novelai'])
  })

  it('keeps old settings (no scene service) and saves the new one', async () => {
    localStorage.setItem('elondia.image', JSON.stringify({ service: 'novelai', sceneAdultService: 'comfyui' }))
    setActivePinia(createPinia())
    const image = useImageSettings()
    expect(image.sceneGeneralService).toBe('')
    expect(image.sceneService(false)).toBe('novelai')
    image.sceneGeneralService = 'openai'
    await new Promise((r) => setTimeout(r, 0))
    setActivePinia(createPinia())
    expect(useImageSettings().sceneService(false)).toBe('openai')
  })

  it('adds a MOSS preset ready for the MOSS layout', () => {
    const image = useImageSettings()
    const p = image.addPreset('moss')
    expect(p).toMatchObject({ mode: 'moss', clipType: 'moss_image', slg: { on: true } })
    expect(image.preset().id).toBe(p.id)
  })
})
