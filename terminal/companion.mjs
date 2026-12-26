// The avatar in the Hermes TUI (`hermes --tui`), drawn out of characters at the right of the chat.
// companion.py writes down what Hermes is doing; this reads it and plays her frames. The player is
// the one in girl.py.
import { readFileSync, statSync, writeFileSync } from 'node:fs'

const SAVED = new URL('../assets/terminal.json', import.meta.url)
const STATE = new URL('../assets/terminal-state.json', import.meta.url)
const PER_SECOND = 8
const SLEEP_AFTER_S = 180
const BESIDE = 62 // columns the chat keeps
const LEAST = 30 // columns of her that always show: her face
const FEELINGS = ['happy', 'sad'] // the ones she has a pose for
const INDEX = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/'
const TYPED = '%/6?_{}=+;<>#'

function paint(color) {
  const rgb = [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16))
  if (rgb[0] + rgb[1] + rgb[2] <= 420) return [`#${color}`, false]
  return ['#' + rgb.map(v => Math.floor(v * 0.86 + 0.5).toString(16).padStart(2, '0')).join(''), true]
}

export function createPlayer({ columns, rows, palette, poses }) {
  const paints = palette.map(paint)
  let pose = 'idle'
  let tick = 0
  return {
    step(wanted) {
      tick++
      pose = poses[wanted] ? wanted : 'idle'
    },
    picture(roomColumns, roomRows) {
      const frames = poses[pose]
      const step = tick % (frames.length * 2 - 2)
      const [glyphs, colors] = frames[step < frames.length ? step : frames.length * 2 - 2 - step]
      const width = Math.min(roomColumns, columns)
      const left = Math.floor((columns - width) / 2)
      const lines = Array.from({ length: Math.min(roomRows, rows) }, (_, y) => {
        const runs = []
        for (let i = y * columns + left; i < y * columns + left + width; i++) {
          const [color, solid] = glyphs[i] === ' ' ? ['', false] : paints[INDEX.indexOf(colors[i])]
          const drawn = solid ? '█' : glyphs[i]
          if (runs.at(-1)?.[0] === color) runs.at(-1)[1] += drawn
          else runs.push([color, drawn])
        }
        return runs
      })
      if (pose === 'working' && lines.length) {
        const first = Math.floor(tick / 2)
        lines[lines.length - 1] = [['#9be28c', Array.from({ length: width }, (_, i) => ((first + i) % 9 === 0 ? ' ' : TYPED[((first + i) * 7) % TYPED.length])).join('')]]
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
  return 'idle'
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
  const wide = columns => Math.max(LEAST, Math.min(frames.columns, columns - BESIDE - 2))

  function Companion({ columns, rows }) {
    const [, redraw] = React.useState(0)
    const her = React.useRef(null)
    if (!her.current) {
      const opened = Date.now() / 1000
      her.current = { player: createPlayer(frames), changed: 0, state: { mood: 'idle', since: opened, until: opened, felt: '', feltUntil: 0, asleep: false }, opened }
    }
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
            }
          }
        } catch { /* nothing written yet */ }
        me.player.step(poseOf(me.state, Date.now() / 1000))
        redraw(n => n + 1)
      }, 1000 / PER_SECOND)
      return () => clearInterval(timer)
    }, [])
    const lines = her.current.player.picture(columns, rows)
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
    help: 'the avatar in the terminal',
    usage: 'usage: /companion brings her or sends her away',
    mode: 'ambient',
    zone: 'bottom-right',
    get width() {
      return wide(process.stdout.columns ?? 80) + 2
    },
    init(arg) {
      const word = arg.trim().toLowerCase()
      return word === '' || word === 'on' ? {} : null
    },
    reduce: state => state,
    render: ({ cols, rows }) => h(Remembered, { columns: wide(process.stdout.columns ?? cols), rows: Math.max(8, rows - 8) }),
  })
  if (isOn()) openWidget(app, {})
}
