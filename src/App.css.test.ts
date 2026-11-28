import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '')
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16)) as [number, number, number]
}

function luminance(hex: string): number {
  const [red, green, blue] = hexToRgb(hex)
  const toLinear = (channel: number): number => {
    const normalized = channel / 255
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * toLinear(red) + 0.7152 * toLinear(green) + 0.0722 * toLinear(blue)
}

function contrastRatio(a: string, b: string): number {
  const lighter = Math.max(luminance(a), luminance(b))
  const darker = Math.min(luminance(a), luminance(b))
  return (lighter + 0.05) / (darker + 0.05)
}

describe('App.css theme tokens', () => {
  it('only keeps theme tokens that are actually consumed', () => {
    const defined = [...css.matchAll(/--[a-z-]+(?=\s*:)/g)].map((match) => match[0])
    const consumed = new Set([...css.matchAll(/var\((--[a-z-]+)\)/g)].map((match) => match[1]))

    expect(defined.filter((token) => !consumed.has(token))).toEqual([])
  })

  it('uses the on-accent token for text on accent surfaces', () => {
    expect(css).not.toMatch(/color:\s*#222\b/)
  })

  it('uses readable text colour in the light shell', () => {
    const lightShell = css.match(/\.app-shell\[data-theme='light'\]\s*\{([^}]*)\}/)?.[1] ?? ''

    expect(lightShell).toContain('color: var(--color-text-primary)')
    expect(lightShell).not.toContain('color: var(--color-bg-card)')
  })

  it('keeps the light-theme focus ring above 3:1 on white', () => {
    const lightTokens = css.match(/\[data-theme='light'\]\s*\{([^}]*)\}/)?.[1] ?? ''
    const focusColor = lightTokens.match(/--color-border-focus:\s*(#[0-9a-f]{6})/i)?.[1]

    expect(focusColor).toBeDefined()
    expect(contrastRatio(focusColor!, '#ffffff')).toBeGreaterThanOrEqual(3)
  })
})
