import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConfigRepository } from '../src/main/configRepository'
import { isSupportedScrcpyVersion } from '../src/main/scrcpy'
import { translate } from '../src/renderer/i18n'
import type { Locale } from '../src/shared/types'

const temporaryDirectories: string[] = []

afterEach(async () => {
  while (temporaryDirectories.length) {
    const directory = temporaryDirectories.pop()!
    await rm(directory, { recursive: true, force: true })
  }
})

describe('ko-KR localization and scrcpy 5.0.1 compatibility', () => {
  it('translates every English key into ko-KR and preserves existing locales', async () => {
    const source = await readFile(resolve('src/renderer/i18n.ts'), 'utf8')
    const enMatch = source.match(/const en: Record<string, string> = \{([\s\S]*?)\n\}/)
    expect(enMatch).not.toBeNull()
    const keyMatches = [...enMatch![1].matchAll(/(?:'([^']+)'|([A-Za-z0-9_]+))\s*:\s*'(?:[^'\\]|\\.)*'/g)]
    const keys = keyMatches.map((match) => match[1] || match[2])
    expect(keys.length).toBeGreaterThan(400)

    for (const key of keys) {
      const translated = translate('ko-KR', key)
      expect(translated.trim().length, `empty ko-KR translation for ${key}`).toBeGreaterThan(0)
    }

    const preservedLocales: Locale[] = ['en', 'zh-CN', 'zh-TW', 'ru', 'ko-KR']
    for (const locale of preservedLocales) {
      expect(translate(locale, 'devices').trim().length).toBeGreaterThan(0)
      expect(translate(locale, 'settings').trim().length).toBeGreaterThan(0)
      for (const key of ['theme', 'themeSystem', 'themeLight', 'themeDark']) {
        expect(translate(locale, key)).not.toBe(key)
        if (locale !== 'en') expect(translate(locale, key)).not.toBe(translate('en', key))
      }
    }

    expect(translate('ko-KR', 'devices')).toBe('기기')
    expect(translate('ko-KR', 'settings')).toBe('설정')
    expect(translate('ko-KR', 'operationFailed')).toBe('작업 실패')
    expect(translate('ko-KR', 'checkRuntimeUpdate')).toBe('런타임 업데이트 확인')
    expect(translate('ko-KR', 'runtimeUpdated')).toBe('scrcpy와 내장 adb가 업데이트되었습니다.')
    expect(translate('en', 'devices')).toBe('Devices')
    expect(translate('zh-CN', 'devices')).toBe('设备')
    expect(translate('zh-TW', 'devices')).toBe('裝置')
    expect(translate('ru', 'devices')).toBe('Устройства')
  })

  it('persists ko-KR locale while preserving existing scrcpyPath and ADB settings', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'scrcpy-gui-ko-'))
    temporaryDirectories.push(directory)
    const repo = new ConfigRepository(directory)

    const loaded = await repo.load(
      JSON.stringify({
        runtime: { scrcpyPath: 'C:\\scrcpy-5.0.1\\scrcpy.exe' },
        locale: 'ko-KR',
        killAdbOnQuit: false
      }),
      'ko-KR'
    )

    expect(loaded.config.locale).toBe('ko-KR')
    expect(loaded.config.runtime.scrcpyPath).toBe('C:\\scrcpy-5.0.1\\scrcpy.exe')
    expect(loaded.config.killAdbOnQuit).toBe(false)

    const saved = await repo.save(loaded.revision, { ...loaded.config, locale: 'ko-KR' })
    expect(saved.ok).toBe(true)
    const reloaded = await new ConfigRepository(directory).load('', 'en')
    expect(reloaded.config.locale).toBe('ko-KR')
    expect(reloaded.config.runtime.scrcpyPath).toBe('C:\\scrcpy-5.0.1\\scrcpy.exe')
  })

  it('accepts scrcpy 5.0.1 runtime version', () => {
    expect(isSupportedScrcpyVersion('scrcpy 5.0.1 <https://github.com/Genymobile/scrcpy>')).toBe(true)
  })
})
