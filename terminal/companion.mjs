// The avatar in the Hermes TUI (`hermes --tui`), drawn out of characters at the right of the chat.
// companion.py writes down what Hermes is doing; this reads it and plays her frames. The player is
// the one in girl.py.
import { readFileSync, statSync, writeFileSync } from 'node:fs'

const SAVED = new URL('../assets/terminal.json', import.meta.url)
const STATE = new URL('../assets/terminal-state.json', import.meta.url)
const PER_SECOND = 8
const SLEEP_AFTER_S = 180
const BESIDE = 62 // columns the chat keeps
const GESTURES = ['wave', 'nod', 'shake', 'bow', 'cheer', 'headpat']
const FEELINGS = ['happy', 'sad', 'surprised', 'angry', 'relaxed']
const FIDGETS = ['glance', 'glance2', 'tilt', 'tilt2', 'shift', 'shift2', 'stretch', 'hands', 'look_around', 'look_around2']
const TIRED = ['yawn', 'doze']
const INDEX = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/'
const TYPED = '%/6?_{}=+;<>#'

function paint(color) {
  const rgb = [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16))
  if (rgb[0] + rgb[1] + rgb[2] <= 420) return [`#${color}`, false]
  return ['#' + rgb.map(v => Math.floor(v * 0.86 + 0.5).toString(16).padStart(2, '0')).join(''), true]
}

export function createPlayer({ palette, sizes }, random = Math.random) {
  const paints = palette.map(paint)
  const clips = sizes.large.clips
  const known = new Map()
  let pose = 'idle'
  let once = []
  let at = 0
  let tick = 0
  let wait = 0
  const rest = () => { wait = Math.floor((7 + random() * 8) * PER_SECOND + 0.5) }
  const begin = names => { once = names.filter(name => clips[name]); at = 0 }
  rest()

  function now() {
    if (once.length) return [once[0], at]
    const count = clips[pose].length
    const step = at % (count * 2 - 2)
    return [pose, step < count ? step : count * 2 - 2 - step]
  }
  /** One row as runs of a color, the full width of the picture. */
  function line(size, number) {
    const key = `${size}${number}`
    if (!known.has(key)) {
      const [glyphs, colors] = sizes[size].lines[number].split('\t')
      const runs = []
      for (let i = 0; i < glyphs.length; i++) {
        const [color, solid] = glyphs[i] === ' ' ? ['', false] : paints[INDEX.indexOf(colors[i])]
        const drawn = solid ? '█' : glyphs[i]
        if (runs.at(-1)?.[0] === color) runs.at(-1)[1] += drawn
        else runs.push([color, drawn])
      }
      known.set(key, [...runs, ['', ' '.repeat(sizes[size].columns - glyphs.length)]])
    }
    return known.get(key)
  }

  return {
    now,
    play: name => begin([name]),
    step(wanted) {
      tick++
      const next = clips[wanted] ? wanted : 'idle'
      if (next !== pose) {
        const straight = `${pose}>${next}`
        begin(clips[straight] ? [straight] : [`${pose}>idle`, `idle>${next}`])
        pose = next
        rest()
        return
      }
      at++
      if (once.length) {
        if (at >= clips[once[0]].length) begin(once.slice(1))
        return
      }
      if ((pose !== 'idle' && pose !== 'tired') || --wait > 0) return
      const moves = pose === 'idle' ? FIDGETS : TIRED
      begin([moves[Math.floor(random() * moves.length)]])
      rest()
    },
    picture(size, rows) {
      const [clip, frame] = now()
      const { columns, clips: mine } = sizes[size]
      const lines = mine[clip][frame].slice(0, rows).map(number => line(size, number))
      if (clip === 'working' && lines.length) {
        const first = Math.floor(tick / 2)
        lines[lines.length - 1] = [['#9be28c', Array.from({ length: columns }, (_, i) => ((first + i) % 9 === 0 ? ' ' : TYPED[((first + i) * 7) % TYPED.length])).join('')]]
      }
      return lines
    },
  }
}

export function poseOf(state, now) {
  if (FEELINGS.includes(state.felt) && now < state.feltUntil) return state.felt
  const mood = state.mood === 'speaking' && now >= state.until ? 'idle' : state.mood
  if (mood !== 'idle') return mood
  if (state.asleep || now - Math.max(state.since, state.until) > SLEEP_AFTER_S) return 'sleep'
  return new Date(now * 1000).getHours() < 6 ? 'tired' : 'idle'
}

function read(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

const isOn = () => read(SAVED)?.on === true

function save(on) {
  try {
    if (isOn() !== on) writeFileSync(SAVED, JSON.stringify({ on }))
  } catch { /* she still shows, she is only not remembered */ }
}

export default function register({ React, Box, Text, defineWidgetApp, openWidget }) {
  const h = React.createElement
  const frames = read(new URL('girl.json', import.meta.url))
  if (!frames) return
  const wide = columns => (columns - frames.sizes.large.columns - 2 >= BESIDE ? 'large' : 'small')

  function Companion({ size, rows, play }) {
    const [, redraw] = React.useState(0)
    const her = React.useRef(null)
    if (!her.current) {
      const opened = Date.now() / 1000
      her.current = { player: createPlayer(frames), changed: 0, played: opened, state: { mood: 'idle', since: opened, until: opened, felt: '', feltUntil: 0, asleep: false, playAt: 0 }, opened }
    }
    React.useEffect(() => {
      if (play) her.current.player.play(play.name)
    }, [play])
    React.useEffect(() => {
      const timer = setInterval(() => {
        const me = her.current
        try {
          const changed = statSync(STATE).mtimeMs
          // What was written before she came is from an earlier session.
          if (changed !== me.changed && changed / 1000 > me.opened) {
            const news = read(STATE)
            if (news) {
              me.changed = changed
              me.state = news
              if (news.playAt > me.played) {
                me.played = news.playAt
                me.player.play(news.play)
              }
            }
          }
        } catch { /* nothing written yet */ }
        me.player.step(poseOf(me.state, Date.now() / 1000))
        redraw(n => n + 1)
      }, 1000 / PER_SECOND)
      return () => clearInterval(timer)
    }, [])
    const lines = her.current.player.picture(size, rows)
    return h(Box, { flexDirection: 'column', flexShrink: 0 }, ...lines.map((runs, y) =>
      h(Text, { key: y, wrap: 'truncate' }, ...runs.map(([color, text], x) => h(Text, color ? { key: x, color } : { key: x }, text)))))
  }

  // Sent away with /companion, she stays away. Closing Hermes also unmounts her, but then the timer never fires.
  function Remembered(props) {
    React.useEffect(() => {
      save(true)
      return () => { setTimeout(() => save(false), 400) }
    }, [])
    return h(Companion, props)
  }

  const app = defineWidgetApp({
    id: 'companion',
    help: `the avatar in the terminal (${GESTURES.join(', ')})`,
    usage: `usage: /companion [${GESTURES.join(' | ')}], or /companion alone to bring her or send her away`,
    mode: 'ambient',
    zone: 'bottom-right',
    get width() {
      return frames.sizes[wide(process.stdout.columns ?? 80)].columns + 2
    },
    init(arg) {
      const word = arg.trim().toLowerCase()
      if (word === '' || word === 'on') return { play: { name: 'wave' } }
      return GESTURES.includes(word) ? { play: { name: word } } : null
    },
    reduce: state => state,
    render: ({ state, cols, rows }) => h(Remembered, { size: wide(process.stdout.columns ?? cols), rows: Math.max(8, rows - 8), play: state.play }),
  })
  if (isOn()) openWidget(app, { play: null })
}
