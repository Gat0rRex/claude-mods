// voice-switch's tests: `claude plugin test <mod folder>`. The test's `on` sits
// beneath the mod and stands in for the PC, so no script runs and voice is untouched.

import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const BAND = {
  plugin: 'voice-switch',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 160,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const NOW = 1_800_000_000_000

/** A PC whose voice state the test sets; running a script changes it as the real one would. */
function stubPc(on: On) {
  const clock = mock.clock(on, { now: NOW })
  const pc = { clock, hearing: false, up: true, call: null as null | { since: number }, runs: [] as string[] }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // Stands for whatever else is in the band.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  on('env.get', () => ({ value: 'C:\\Users\\me' }))
  on('http.fetch', () =>
    pc.up ? { value: { status: 200, ok: true, headers: {}, text: '' } } : { deny: 'refused' },
  )
  on('fs.stat', (_, e) => {
    const now = clock.now()
    const mtimeMs = /alive$/.test(e.path)
      ? (pc.up ? now - 1000 : null)
      : /talking$/.test(e.path)
        ? (pc.hearing ? now - 100 : null)
        : pc.call?.since
    return mtimeMs ? { value: { kind: 'file', size: 1, mtimeMs, isLink: false } } : { deny: 'ENOENT' }
  })
  // The lock names the app's folder; only owner.json knows the session's own.
  on('fs.read', (_, e) => ({
    value: JSON.stringify(
      /owner.json$/.test(e.path)
        ? { session_id: 's1', cwd: 'G:\\Work\\Game', title: 'Fix the jump' }
        : { held: false, session_id: 's1', project_path: 'C:\\Users\\me\\Desktop' },
    ),
  }))
  on('process.run', (_, e) => {
    pc.runs.push(e.argv.join(' '))
    pc.up = !e.argv.join(' ').includes('stop-voice')
    pc.call = null
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  return pc
}

type Mounted = { find: (by: { type: 'Text'; text: RegExp }) => Promise<{ text: string } | undefined> }

/** The row's words once a look or a script has landed; the first look is not awaited by the start. */
async function words(ui: Mounted, text: RegExp): Promise<string | undefined> {
  for (let tries = 0; tries < 200; tries += 1) {
    const found = await ui.find({ type: 'Text', text })
    if (found) {
      return found.text
    }
  }
  return undefined
}

const START = { cwd: '/', surface: 'desktop', isInteractive: true } as const

test('idle voice turns off in one click, and the row offers it back', async ($, on) => {
  const pc = stubPc(on)
  await $.session.start(START)
  const ui = await $.ui.mount(BAND)
  expect(await words(ui, /Voice on/)).toBe('Voice on · talk key on · nobody listening')
  expect(await words(ui, /engine/)).toBe('engine') // the row sits above other lines, never over them

  await ui.press({ key: 'voice-off' })
  expect(pc.runs.length).toBe(1)
  expect(pc.runs[0]).toContain('C:/Users/me/.voicemode/bin/stop-voice.ps1')
  expect(await words(ui, /Voice off/)).toBe('Voice off')

  await ui.press({ key: 'voice-on' })
  expect(pc.runs[1]).toContain('start-voice.ps1')
  await ui.unmount()
})

test('voice in use is not cut off without a second click', async ($, on) => {
  const pc = stubPc(on)
  pc.call = { since: NOW - 10_000 }
  await $.session.start(START)
  const ui = await $.ui.mount(BAND)
  expect(await words(ui, /in use/)).toContain('Game')
  await ui.press({ key: 'voice-off' })
  expect(pc.runs.length).toBe(0)
  expect(await words(ui, /for every session/)).toContain('Game')

  await ui.press({ key: 'keep-on' })
  expect(pc.runs.length).toBe(0)
  await ui.press({ key: 'voice-off' })
  await ui.press({ key: 'confirm-off' })
  expect(pc.runs.length).toBe(1)
  await ui.unmount()
})

test('a call far past the listen limit is called stuck', async ($, on) => {
  const pc = stubPc(on)
  pc.call = { since: NOW - 6 * 60_000 }
  await $.session.start(START)
  const ui = await $.ui.mount(BAND)
  expect(await words(ui, /stuck/)).toContain('in use for 6 min by session “Fix the jump” in Game, may be stuck')
  await ui.unmount()
})

test('the row follows voice by itself, with no click', async ($, on) => {
  const pc = stubPc(on)
  await $.session.start(START)
  const ui = await $.ui.mount(BAND)
  expect(await words(ui, /nobody listening/)).toBeDefined()

  pc.call = { since: NOW }
  await pc.clock.advance(1_000)
  expect(await words(ui, /in use/)).toContain('Game')

  pc.call = null
  pc.hearing = true
  await pc.clock.advance(1_000)
  expect(await words(ui, /hearing you/)).toBeDefined()

  pc.hearing = false
  await pc.clock.advance(1_000)
  expect(await words(ui, /nobody listening/)).toBeDefined()
  await ui.unmount()
})
