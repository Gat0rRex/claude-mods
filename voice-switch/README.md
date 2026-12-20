# voice-switch

One row above the prompt for a local VoiceMode setup on Windows: whether Whisper and Kokoro are running, whether a session is speaking or listening, and buttons to turn voice and the hold-to-talk key on or off.

It expects `~/.voicemode/bin/start-voice.ps1` and `stop-voice.ps1`, `~/.claude/scripts/claude_voice_aside.py`, and the services on 127.0.0.1:2022 and 127.0.0.1:8880. Voice is shared by every session on the PC, so a button affects all of them, and turning voice off while a session is using it asks first.

Install: `/plugin install voice-switch --marketplace Gat0rRex/claude-mods`

Tests: `claude plugin test voice-switch < /dev/null`
