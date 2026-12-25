import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  })
  const view = {
    append: vi.fn(),
    appendMarker: vi.fn(),
    reset: vi.fn(),
    mapLines: vi.fn(),
    refit: vi.fn(),
    setPaused: vi.fn(),
    filteredText: () => [],
    paused: false,
    pending: 0,
    wrap: true,
  }
  return { view, startPodLogs: vi.fn(), stopPodLogs: vi.fn(), eventsOn: vi.fn() }
})

vi.mock('@/lib/api', () => ({
  api: { startPodLogs: mocks.startPodLogs, stopPodLogs: mocks.stopPodLogs, saveTextFile: vi.fn() },
}))
vi.mock('@/lib/runtime', () => ({ EventsOn: mocks.eventsOn, EventsOff: vi.fn() }))
vi.mock('@/features/_shared/useLogTerminal', () => ({ useLogTerminal: () => mocks.view }))
vi.mock('@/features/_shared/LogViewport', () => ({ LogViewport: () => null }))
// Radix menus don't open under jsdom; a native select drives the same onChange.
vi.mock('@/features/_shared/InlinePicker', () => ({
  InlinePicker: ({
    value,
    options,
    onChange,
    ariaLabel,
  }: {
    value: string
    options: ReadonlyArray<string | { value: string; label?: string }>
    onChange: (value: string) => void
    ariaLabel: string
  }) => (
    <select aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => {
        const opt = typeof o === 'string' ? { value: o } : o
        return (
          <option key={opt.value} value={opt.value}>
            {opt.label ?? opt.value}
          </option>
        )
      })}
    </select>
  ),
}))

import type { PodDetail } from '@/lib/api'
import { PodLogsTab } from './PodLogsTab'

const detail = {
  name: 'api-0',
  namespace: 'default',
  containers: [{ name: 'app', restartCount: 1 }],
  initContainers: [],
} as unknown as PodDetail

describe('PodLogsTab tail', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    let n = 0
    mocks.startPodLogs.mockImplementation(async () => `log-${++n}`)
    mocks.stopPodLogs.mockResolvedValue(undefined)
    mocks.eventsOn.mockImplementation(() => () => {})
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const pick = (label: string, value: string) =>
    act(async () => {
      const select = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

  it('starts from the last 200 lines', async () => {
    await act(async () => root.render(<PodLogsTab detail={detail} contextName="cluster-a" active />))
    expect(mocks.startPodLogs).toHaveBeenCalledWith('cluster-a', 'default', 'api-0', 'app', true, false, 200, false)
    expect(mocks.view.reset).toHaveBeenLastCalledWith(expect.stringContaining('# streaming app (last 200 lines)'))
  })

  it('restarts the stream from the whole log when Whole log is picked', async () => {
    await act(async () => root.render(<PodLogsTab detail={detail} contextName="cluster-a" active />))
    await pick('Select how many lines to load', '0')

    expect(mocks.stopPodLogs).toHaveBeenCalledWith('log-1')
    expect(mocks.startPodLogs).toHaveBeenLastCalledWith('cluster-a', 'default', 'api-0', 'app', true, false, 0, false)
    expect(mocks.view.reset).toHaveBeenLastCalledWith(expect.stringContaining('# streaming app (whole log)'))
  })

  it('applies the tail to the previous instance too', async () => {
    await act(async () => root.render(<PodLogsTab detail={detail} contextName="cluster-a" active />))
    await pick('Select how many lines to load', '1000')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Show previous container logs"]')!.click()
    })

    expect(mocks.startPodLogs).toHaveBeenLastCalledWith('cluster-a', 'default', 'api-0', 'app', false, true, 1000, false)
    expect(mocks.view.reset).toHaveBeenLastCalledWith(
      expect.stringContaining('# previous instance of app (last 1000 lines before termination)'),
    )
    expect(container.querySelector('[role="status"]')?.textContent).toBe('previous')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Show previous container logs"]')!.click()
    })
    expect(mocks.startPodLogs).toHaveBeenLastCalledWith('cluster-a', 'default', 'api-0', 'app', true, false, 1000, false)
    expect(container.querySelector('[role="status"]')?.textContent).toBe('live')
  })

  it('leaves previous mode when the selected container has never restarted', async () => {
    const multi = { ...detail, containers: [...detail.containers, { name: 'sidecar', restartCount: 0 }] } as PodDetail
    await act(async () => root.render(<PodLogsTab detail={multi} contextName="cluster-a" active />))
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Show previous container logs"]')!.click()
    })
    expect(container.querySelector('[role="status"]')?.textContent).toBe('previous')

    await pick('Select container', 'sidecar')
    const previous = container.querySelector<HTMLButtonElement>('button[aria-label="Show previous container logs"]')!
    expect(previous.disabled).toBe(true)
    expect(previous.getAttribute('aria-pressed')).toBe('false')
    expect(previous.parentElement?.title).toContain('has not restarted')
    expect(container.querySelector('[role="status"]')?.textContent).toBe('live')
    expect(mocks.startPodLogs).toHaveBeenLastCalledWith('cluster-a', 'default', 'api-0', 'sidecar', true, false, 200, false)
  })

  it('follows a new container link in the same mounted inspector without losing the tail selection', async () => {
    const multi = { ...detail, containers: [...detail.containers, { name: 'sidecar', restartCount: 0 }] } as PodDetail
    await act(async () => root.render(<PodLogsTab detail={multi} contextName="cluster-a" initialContainer="app" active />))
    await pick('Select how many lines to load', '1000')
    await act(async () => root.render(<PodLogsTab detail={multi} contextName="cluster-a" initialContainer="sidecar" active />))

    expect(mocks.startPodLogs).toHaveBeenLastCalledWith('cluster-a', 'default', 'api-0', 'sidecar', true, false, 1000, false)
    expect(mocks.stopPodLogs).toHaveBeenCalledWith('log-2')

    await pick('Select container', 'app')
    const starts = mocks.startPodLogs.mock.calls.length
    await act(async () => root.render(<PodLogsTab detail={{ ...multi } as PodDetail} contextName="cluster-a" initialContainer="sidecar" active={false} />))
    expect(mocks.startPodLogs).toHaveBeenCalledTimes(starts)
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Select container"]')?.value).toBe('app')
  })

  it('honors a repeated explicit container request after a manual selection but ignores passive refreshes', async () => {
    const multi = { ...detail, containers: [...detail.containers, { name: 'sidecar', restartCount: 0 }] } as PodDetail
    const render = (requestId?: number) => root.render(
      <PodLogsTab detail={{ ...multi } as PodDetail} contextName="cluster-a" initialContainer="app" containerRequestId={requestId} active />,
    )
    await act(async () => render(1))
    await pick('Select how many lines to load', '1000')
    await pick('Select container', 'sidecar')
    const starts = mocks.startPodLogs.mock.calls.length
    await act(async () => render(1))
    expect(mocks.startPodLogs).toHaveBeenCalledTimes(starts)
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Select container"]')?.value).toBe('sidecar')
    await act(async () => render())
    expect(mocks.startPodLogs).toHaveBeenCalledTimes(starts)
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Select container"]')?.value).toBe('sidecar')
    await act(async () => render(2))
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Select container"]')?.value).toBe('app')
    expect(mocks.startPodLogs).toHaveBeenCalledTimes(starts + 1)
    expect(mocks.startPodLogs).toHaveBeenLastCalledWith('cluster-a', 'default', 'api-0', 'app', true, false, 1000, false)
    await act(async () => render(3))
    expect(mocks.startPodLogs).toHaveBeenCalledTimes(starts + 1)
  })

  it('restarts the stream with timestamps only the first time they are turned on', async () => {
    await act(async () => root.render(<PodLogsTab detail={detail} contextName="cluster-a" active timestampsOption />))
    const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-label="Show Timestamps"]')!
    expect(toggle().getAttribute('aria-pressed')).toBe('false')

    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(mocks.stopPodLogs).toHaveBeenCalledWith('log-1')
    expect(mocks.startPodLogs).toHaveBeenLastCalledWith('cluster-a', 'default', 'api-0', 'app', true, false, 200, true)

    const starts = mocks.startPodLogs.mock.calls.length
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    await act(async () => toggle().click())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')
    expect(mocks.startPodLogs).toHaveBeenCalledTimes(starts)
  })

  it('hides the timestamps controls unless the view offers it', async () => {
    await act(async () => root.render(<PodLogsTab detail={detail} contextName="cluster-a" active />))
    expect(container.querySelector('button[aria-label="Show Timestamps"]')).toBeNull()
    expect(container.querySelector('button[aria-label*=" timestamps, switch to "]')).toBeNull()
  })

  it('switches timestamps between UTC and IST without restarting the stream', async () => {
    const zone = () => container.querySelector<HTMLButtonElement>('button[aria-label*=" timestamps, switch to "]')
    const toggleZone = () => act(async () => zone()!.click())
    await act(async () => root.render(<PodLogsTab detail={detail} contextName="cluster-a" active timestampsOption />))
    expect(zone()).toBeNull()
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Show Timestamps"]')!.click())
    expect(zone()?.textContent).toBe('UTC')
    const starts = mocks.startPodLogs.mock.calls.length
    const listener = mocks.eventsOn.mock.calls.filter(([name]) => name.startsWith('pod:logs:line:')).at(-1)![1]
    const texts = () => mocks.view.append.mock.calls.at(-1)![0].map((line: { text: string }) => line.text)
    const utc = '2026-05-16T17:50:33.123Z hello'

    listener([utc])
    expect(texts()).toEqual([`${utc}`])
    const shown = mocks.view.append.mock.calls.at(-1)![0][0]

    await toggleZone()
    expect(zone()?.textContent).toBe('IST')
    listener([utc])
    expect(texts()).toEqual(['2026-05-16T23:20:33.123+05:30 hello'])
    // Lines already on screen are converted too.
    expect(mocks.view.mapLines.mock.calls.at(-1)![0](shown).text).toBe('2026-05-16T23:20:33.123+05:30 hello')

    // Off hides the timestamps and the label; on again restores the chosen zone.
    const toggle = () => act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Show Timestamps"]')!.click())
    await toggle()
    expect(zone()).toBeNull()
    listener([utc])
    expect(texts()).toEqual(['hello'])
    expect(mocks.view.mapLines.mock.calls.at(-1)![0](shown).text).toBe('hello')
    await toggle()
    expect(zone()?.textContent).toBe('IST')
    listener([utc])
    expect(texts()).toEqual(['2026-05-16T23:20:33.123+05:30 hello'])

    await toggleZone()
    expect(zone()?.textContent).toBe('UTC')
    listener([utc])
    expect(texts()).toEqual([`${utc}`])
    expect(mocks.startPodLogs).toHaveBeenCalledTimes(starts)
  })
})
