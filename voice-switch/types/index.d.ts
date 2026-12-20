// voice-switch's shared values: what the listeners write and the row reads.

export type VoiceReading = {
  whisper: boolean
  kokoro: boolean
  talkKey: boolean
  /** The talk key is held down and recording. */
  hearing: boolean
  /** The session speaking or listening right now, as the row words it, and since when (epoch ms). */
  call: { where: string; since: number } | null
  /** When this was read, so "for 5 min" needs no clock call while drawing. */
  at: number
}

/** The one action under way; the buttons are away until it ends. */
export type VoiceAction = 'voice-on' | 'voice-off' | 'key-on' | 'key-off'

declare module 'claude-code' {
  interface PluginState {
    'voice-switch': {
      reading: VoiceReading | null
      action: VoiceAction | null
      isConfirming: boolean
    }
  }
}
