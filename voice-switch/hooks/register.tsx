// voice-switch: the hooks module.
//
// ROLE
// One row above the prompt for a local VoiceMode setup (the README lists what it
// expects): is it on, is a session speaking or listening,
// and buttons for voice and the hold-to-talk key. Voice is shared by every
// session on the PC, so the row reads and switches the whole PC's voice.
//
// The buttons run the scripts that already own each job (start-voice.ps1,
// stop-voice.ps1, claude_voice_aside.py). Nothing about the services lives here.
//
// EVENT FLOW
//   session.start ─> clock.every ─> refresh() ─> $.state 'reading' ─┐
//   a button ─> act() ─> $.state 'action' ─> script ─> refresh()    ├─> ui.render AbovePrompt
//   "Turn voice off" mid-conversation ─> $.state 'isConfirming' ────┘
//
// It polls because voice is changed from outside the session (a terminal,
// another session), and no event reports that. Every second it checks a few small
// files, and every fifth time it also asks the two services on 127.0.0.1.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { VoiceAction, VoiceReading } from '../types'

const LOOK_EVERY_MS = 1_000 // a press of the talk key can be this short
const ASK_SERVICES_EVERY = 5 // looks
// claude_voice_aside.py's listener touches its `alive` file every few seconds.
const KEY_ALIVE_MS = 20_000
// It touches `talking` while it records; the launcher uses the same limit.
const TALKING_MS = 1_500
// VoiceMode stops listening after 2 minutes, so a call this old is likely stuck.
const STUCK_MS = 4 * 60_000

const WHISPER = 'http://127.0.0.1:2022/'
const KOKORO = 'http://127.0.0.1:8880/health'

const readingAtom = atom({ plugin: 'voice-switch', key: 'reading' } as const, null)
const actionAtom = atom({ plugin: 'voice-switch', key: 'action' } as const, null)
const confirmingAtom = atom({ plugin: 'voice-switch', key: 'isConfirming' } as const, false)

const DOING: Record<VoiceAction, string> = {
  'voice-on': 'Turning voice on (about 20 seconds)…',
  'voice-off': 'Turning voice off…',
  'key-on': 'Turning the talk key on…',
  'key-off': 'Turning the talk key off…',
}

async function homeDir($: EngineInterface): Promise<string> {
  return ((await $.env.get('USERPROFILE')) ?? '').replaceAll('\\', '/')
}

// ---------------------------------------------------------------------------
// Looking
// ---------------------------------------------------------------------------

async function answers($: EngineInterface, url: string): Promise<boolean> {
  try {
    return (await $.http.fetch(url, { timeoutMs: 1_500 })).ok
  } catch {
    return false // nothing listens on the port
  }
}

/**
 * The session's own folder and name. VoiceMode's lock names the folder its server
 * was started in, which the desktop app makes the same for every session.
 */
async function ownerOf($: EngineInterface, home: string, session?: string | null): Promise<{ cwd?: string; title?: string | null } | undefined> {
  try {
    const owner = JSON.parse(await $.fs.read(`${home}/.voicemode/aside/owner.json`)) as {
      session_id?: string
      cwd?: string
      title?: string | null
    }
    return session && owner.session_id === session ? owner : undefined
  } catch {
    return undefined // no session has spoken yet
  }
}

/** VoiceMode's lock file exists while a converse call speaks or listens. */
async function currentCall($: EngineInterface, home: string): Promise<VoiceReading['call']> {
  const path = `${home}/.voicemode/conch`
  try {
    const { mtimeMs } = await $.fs.stat(path)
    const lock = JSON.parse(await $.fs.read(path)) as {
      held?: boolean
      project_path?: string | null
      session_id?: string | null
    }
    if (lock.held) {
      return null // the floor is kept between two calls; nobody is speaking
    }
    const owner = await ownerOf($, home, lock.session_id)
    const folder = (owner?.cwd ?? lock.project_path ?? '').split(/[\\/]/).filter(Boolean).pop() ?? 'unknown folder'
    const where = owner?.title ? `by session “${owner.title}” in ${folder}` : `in ${folder}`
    return { where, since: mtimeMs }
  } catch {
    return null // no file: no call
  }
}

async function isFresh($: EngineInterface, path: string, limitMs: number): Promise<boolean> {
  try {
    const { mtimeMs } = await $.fs.stat(path)
    return (await $.clock.now()) - mtimeMs < limitMs
  } catch {
    return false
  }
}

async function look($: EngineInterface, known?: VoiceReading | null): Promise<VoiceReading> {
  const home = await homeDir($)
  const at = await $.clock.now()
  const [whisper, kokoro, talkKey, hearing, call] = await Promise.all([
    known ? known.whisper : answers($, WHISPER),
    known ? known.kokoro : answers($, KOKORO),
    isFresh($, `${home}/.voicemode/aside/alive`, KEY_ALIVE_MS),
    isFresh($, `${home}/.voicemode/aside/talking`, TALKING_MS),
    currentCall($, home),
  ])
  return { whisper, kokoro, talkKey, hearing, call, at }
}

const isStuck = (r: VoiceReading) => r.call !== null && r.at - r.call.since > STUCK_MS

/** What the row shows, so an unchanged look writes nothing and redraws nothing. */
const shown = (r: VoiceReading | null) =>
  r && JSON.stringify([r.whisper, r.kokoro, r.talkKey, r.hearing, r.call, isStuck(r) && Math.floor((r.at - r.call!.since) / 60_000)])

async function refresh($: EngineInterface, isQuick = false): Promise<VoiceReading> {
  const before = await read($, readingAtom)
  const now = await look($, isQuick ? before : null)
  if (shown(now) !== shown(before)) {
    await update($, readingAtom, () => now)
    // This write comes from a timer, maybe between turns; ask for the redraw outright.
    $.ui.invalidate('ui.render')
  }
  return now
}

// ---------------------------------------------------------------------------
// Switching
// ---------------------------------------------------------------------------

function commandFor(action: VoiceAction, home: string): string[] {
  const powershell = ['pwsh', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File']
  const talkKey = ['py', '-3', `${home}/.claude/scripts/claude_voice_aside.py`]
  switch (action) {
    case 'voice-on':
      return [...powershell, `${home}/.voicemode/bin/start-voice.ps1`]
    case 'voice-off':
      return [...powershell, `${home}/.voicemode/bin/stop-voice.ps1`]
    case 'key-on':
      return [...talkKey, '--on']
    case 'key-off':
      return [...talkKey, '--off']
  }
}

/** Triggered by a button. Runs the script, then looks again so the row is right at once. */
async function act($: EngineInterface, action: VoiceAction): Promise<void> {
  await update($, confirmingAtom, () => false)
  let isMine = false
  await update($, actionAtom, current => {
    isMine = current === null
    return current ?? action
  })
  if (!isMine) {
    return // a second click while the first still runs
  }
  try {
    const argv = commandFor(action, await homeDir($))
    const { exitCode, stdout, stderr } = await $.process.run(argv, { timeoutMs: 120_000 })
    if (exitCode !== 0) {
      const why = (stderr.trim() || stdout.trim()).split('\n').pop() ?? ''
      $.ui.toast(`That did not work: ${why.slice(0, 160)}`, { timeoutMs: 10_000 })
    }
  } catch (error) {
    $.ui.toast(`That did not work: ${String(error).slice(0, 160)}`, { timeoutMs: 10_000 })
  } finally {
    await update($, actionAtom, () => null)
    await refresh($)
  }
}

/** Turning voice off cuts off whoever is speaking, in any session, so ask first. */
async function askOrTurnOff($: EngineInterface): Promise<void> {
  const { call } = await refresh($)
  if (call) {
    await update($, confirmingAtom, () => true)
    return
  }
  await act($, 'voice-off')
}

// ---------------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // A reload can land while a script runs; its `finally` is gone with the old copy.
    await update($, actionAtom, () => null)
    await update($, confirmingAtom, () => false)

    let isLooking = false
    let looks = 0
    const tick = async () => {
      if (isLooking) {
        return
      }
      isLooking = true
      try {
        await refresh($, looks % ASK_SERVICES_EVERY !== 0)
        looks += 1
      } finally {
        isLooking = false
      }
    }
    void tick()
    $.clock.every(LOOK_EVERY_MS, () => void tick())
    return started
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const reading = await read($, readingAtom)
    if (e.props.hasSurvey || reading === null) {
      return next(e)
    }
    const action = await read($, actionAtom)
    const isConfirming = await read($, confirmingAtom)
    const { Box, Button, Text } = $.ui.resolve(e)
    // Like the other band mods: draw above whatever the chain beneath draws, never over it.
    const beneath = await next(e)
    const above = (row: JSX.Element) => (
      <Box flexDirection="column">
        {row}
        {beneath}
      </Box>
    )

    if (action) {
      return above(<Text dimColor>{DOING[action]}</Text>)
    }

    const { whisper, kokoro, talkKey, hearing, call } = reading
    const turnOn = <Button key="voice-on" label="Turn voice on" onPress={() => act($, 'voice-on')} />
    if (!whisper && !kokoro) {
      return above(
        <Box gap="sm">
          <Text dimColor>Voice off</Text>
          {turnOn}
        </Box>,
      )
    }

    if (isConfirming) {
      return above(
        <Box gap="sm">
          <Text color="warning">
            {call ? `Voice is in use ${call.where}. Turn it off for every session?` : 'Turn voice off for every session?'}
          </Text>
          <Button key="confirm-off" label="Turn off" onPress={() => act($, 'voice-off')} />
          <Button key="keep-on" label="Keep on" onPress={() => update($, confirmingAtom, () => false)} />
        </Box>,
      )
    }

    const isWhole = whisper && kokoro
    const minutes = call ? Math.floor((reading.at - call.since) / 60_000) : 0
    const use = hearing
      ? 'hearing you (talk key)'
      : !call
      ? 'nobody listening'
      : isStuck(reading)
        ? `in use for ${minutes} min ${call.where}, may be stuck`
        : `in use ${call.where}`
    const voice = isWhole ? 'Voice on' : `Voice partly on: ${whisper ? 'Kokoro (speech)' : 'Whisper (hearing)'} is down`
    const line = `${voice} · talk key ${talkKey ? 'on' : 'off'} · ${use}`
    const isWarning = !isWhole || isStuck(reading)
    const isBusy = hearing || call !== null

    return above(
      <Box gap="sm">
        {isWarning ? <Text color="warning">{line}</Text> : isBusy ? <Text color="success">{line}</Text> : <Text dimColor>{line}</Text>}
        {isWhole ? null : turnOn}
        <Button
          key="key"
          label={talkKey ? 'Talk key off' : 'Talk key on'}
          onPress={() => act($, talkKey ? 'key-off' : 'key-on')}
        />
        <Button key="voice-off" label="Turn voice off" onPress={() => askOrTurnOff($)} />
      </Box>,
    )
  })
}
